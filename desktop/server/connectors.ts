import type { ConnectorInfo } from '../shared/types';
import type { Actor } from './auth';
import type { AleDb } from './db';
import { AleError, errorMessage } from './errors';
import { decryptSecret, encryptSecret } from './secrets';
import type { Workspace } from './workspace';

const SEEDS: Array<Pick<ConnectorInfo, 'id' | 'type' | 'name' | 'status' | 'statusDetail'>> = [
  {
    id: 'filesystem',
    type: 'filesystem',
    name: 'Local files',
    status: 'ready',
    statusDetail: 'Reads and writes stay inside the ALE workspace folder Files.',
  },
  {
    id: 'calendar',
    type: 'calendar',
    name: 'Local calendar',
    status: 'ready',
    statusDetail: 'Events are stored on this computer. iCal export is available.',
  },
  {
    id: 'notes',
    type: 'notes',
    name: 'Markdown notes',
    status: 'ready',
    statusDetail: 'Notes are Markdown files in the ALE workspace.',
  },
  {
    id: 'tasks',
    type: 'tasks',
    name: 'Local tasks',
    status: 'ready',
    statusDetail: 'Tasks are stored on this computer.',
  },
  {
    id: 'imap',
    type: 'imap',
    name: 'IMAP and SMTP mail',
    status: 'not_configured',
    statusDetail: 'Not configured — requires credentials.',
  },
  {
    id: 'gmail',
    type: 'gmail',
    name: 'Gmail and Google Calendar',
    status: 'not_configured',
    statusDetail: 'Not configured — requires credentials.',
  },
  {
    id: 'caldav',
    type: 'caldav',
    name: 'CalDAV calendar',
    status: 'not_configured',
    statusDetail: 'Not configured — requires credentials.',
  },
];

export class ConnectorService {
  constructor(
    private readonly db: AleDb,
    private readonly workspace: Workspace,
    private readonly masterKey: Buffer,
    private readonly now: () => Date,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.seed();
  }

  private seed(): void {
    const now = this.now().toISOString();
    for (const seed of SEEDS) {
      if (!this.db.getConnector(seed.id)) {
        this.db.upsertConnector(
          {
            ...seed,
            permissions: { read: true, write: true },
            config: {},
          },
          now,
        );
      }
    }
  }

  list(): ConnectorInfo[] {
    return this.db.listConnectors().map((item) => this.publicConnector(item));
  }

  private publicConnector(item: ConnectorInfo): ConnectorInfo {
    const config = { ...item.config };
    for (const key of Object.keys(config)) {
      if (/password|secret|token/i.test(key)) config[key] = config[key] ? 'saved' : '';
    }
    return { ...item, config };
  }

  update(
    id: string,
    patch: { permissions?: { read: boolean; write: boolean }; config?: Record<string, string>; enabled?: boolean },
    actor: Actor,
  ): ConnectorInfo {
    if (actor.kind !== 'user') {
      throw new AleError('FORBIDDEN', 'Only you can change connector settings.', 403);
    }
    const current = this.db.getConnector(id);
    if (!current) throw new AleError('NOT_FOUND', 'Connector not found.', 404);
    const config = { ...current.config };
    if (patch.config) {
      for (const [key, value] of Object.entries(patch.config)) {
        if (/password|secret|token/i.test(key)) {
          if (value) this.saveSecret(`${id}:${key}`, value);
        } else {
          config[key] = value.slice(0, 300);
        }
      }
    }
    const next: ConnectorInfo = {
      ...current,
      permissions: patch.permissions ?? current.permissions,
      config,
      status: patch.enabled === false ? 'disabled' : current.status === 'disabled' && patch.enabled ? 'not_configured' : current.status,
      statusDetail: current.statusDetail,
    };
    if (id === 'imap' || id === 'gmail' || id === 'caldav') {
      const configured = this.isConfigured(id, next);
      if (next.status !== 'disabled') {
        next.status = configured ? (id === 'gmail' && !this.readSecret('gmail:refresh_token') ? 'awaiting_oauth' : next.status) : 'not_configured';
        if (!configured) next.statusDetail = 'Not configured — requires credentials.';
        else if (id === 'gmail' && !this.readSecret('gmail:refresh_token')) {
          next.status = 'awaiting_oauth';
          next.statusDetail = 'Credentials saved. Finish Google sign-in to connect.';
        } else if (next.status !== 'ready' && next.status !== 'error') {
          next.statusDetail = 'Credentials saved. Test the connection.';
        }
      }
    }
    this.db.upsertConnector(next, this.now().toISOString());
    this.db.audit(this.now().toISOString(), 'user', 'connector_updated', { id });
    return this.publicConnector(next);
  }

  async test(id: string, actor: Actor): Promise<ConnectorInfo> {
    if (actor.kind !== 'user') throw new AleError('FORBIDDEN', 'Only you can test a connector.', 403);
    const current = this.db.getConnector(id);
    if (!current) throw new AleError('NOT_FOUND', 'Connector not found.', 404);
    if (id === 'imap') return this.testImap(current);
    if (id === 'caldav') return this.testCalDav(current);
    if (id === 'gmail') {
      if (!this.isConfigured('gmail', current)) {
        throw new AleError('NOT_CONFIGURED', 'Not configured — requires credentials.', 409);
      }
      return this.publicConnector(current);
    }
    return this.publicConnector(current);
  }

  gmailAuthUrl(redirectUri: string): string {
    const clientId = this.db.getConnector('gmail')?.config.clientId ?? '';
    const secret = this.readSecret('gmail:clientSecret');
    if (!clientId || !secret) {
      throw new AleError('NOT_CONFIGURED', 'Not configured — requires credentials.', 409);
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events',
      access_type: 'offline',
      prompt: 'consent',
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async finishGmail(code: string, redirectUri: string): Promise<void> {
    const clientId = this.db.getConnector('gmail')?.config.clientId ?? '';
    const secret = this.readSecret('gmail:clientSecret');
    if (!clientId || !secret) throw new AleError('NOT_CONFIGURED', 'Not configured — requires credentials.', 409);
    const body = new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: secret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });
    const response = await this.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    const json = (await response.json()) as { refresh_token?: string; error?: string };
    if (!response.ok || !json.refresh_token) {
      throw new AleError('OAUTH_FAILED', json.error ?? 'Google did not return a refresh token.', 502);
    }
    this.saveSecret('gmail:refresh_token', json.refresh_token);
    const current = this.db.getConnector('gmail');
    if (current) {
      this.db.upsertConnector(
        { ...current, status: 'ready', statusDetail: 'Gmail is connected.' },
        this.now().toISOString(),
      );
    }
  }

  async sendMail(input: { to: string; subject: string; text: string }): Promise<{ accepted: string[] }> {
    const connector = this.db.getConnector('imap');
    if (!connector || connector.status === 'not_configured' || !connector.config.smtpHost) {
      throw new AleError('NOT_CONFIGURED', 'Mail is not configured — requires credentials.', 409);
    }
    if (!connector.permissions.write) throw new AleError('FORBIDDEN', 'Mail sending is turned off for this connector.', 403);
    const password = this.readSecret('imap:password');
    if (!password) throw new AleError('NOT_CONFIGURED', 'Mail is not configured — requires credentials.', 409);
    const nodemailer = await import('nodemailer');
    const transport = nodemailer.createTransport({
      host: connector.config.smtpHost,
      port: Number(connector.config.smtpPort || 587),
      secure: connector.config.smtpSecure === 'true',
      auth: { user: connector.config.user, pass: password },
    });
    const info = await transport.sendMail({
      from: connector.config.user,
      to: input.to,
      subject: input.subject,
      text: input.text,
    });
    return { accepted: (info.accepted ?? []).map(String) };
  }

  listFiles(): ReturnType<Workspace['list']> {
    this.assertReadable('filesystem');
    return this.workspace.list('Files');
  }

  listNotes(): Array<{ name: string; path: string }> {
    this.assertReadable('notes');
    return this.workspace
      .list('Notes')
      .filter((item) => !item.directory && item.name.endsWith('.md'))
      .map((item) => ({ name: item.name, path: item.path }));
  }

  writeNote(title: string, content: string): { path: string } {
    this.assertWritable('notes');
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'note';
    const rel = `Notes/${slug}.md`;
    this.workspace.writeText(rel, `# ${title}\n\n${content}\n`);
    return { path: rel };
  }

  readSecret(name: string): string | null {
    const packed = this.db.getSecret(name);
    if (!packed) return null;
    return decryptSecret(this.masterKey, packed);
  }

  saveSecret(name: string, value: string): void {
    this.db.setSecret(name, encryptSecret(this.masterKey, value), this.now().toISOString());
  }

  private isConfigured(id: string, connector: ConnectorInfo): boolean {
    if (id === 'imap') return Boolean(connector.config.host && connector.config.user && this.readSecret('imap:password'));
    if (id === 'gmail') return Boolean(connector.config.clientId && this.readSecret('gmail:clientSecret'));
    if (id === 'caldav') return Boolean(connector.config.url && connector.config.user && this.readSecret('caldav:password'));
    return true;
  }

  private async testImap(current: ConnectorInfo): Promise<ConnectorInfo> {
    if (!this.isConfigured('imap', current)) {
      throw new AleError('NOT_CONFIGURED', 'Not configured — requires credentials.', 409);
    }
    try {
      const { ImapFlow } = await import('imapflow');
      const client = new ImapFlow({
        host: current.config.host ?? '',
        port: Number(current.config.port || 993),
        secure: current.config.secure !== 'false',
        auth: { user: current.config.user ?? '', pass: this.readSecret('imap:password') ?? '' },
        logger: false,
        socketTimeout: 4000,
        greetingTimeout: 4000,
      });
      await client.connect();
      await client.logout();
      const next = { ...current, status: 'ready' as const, statusDetail: 'IMAP connection succeeded.' };
      this.db.upsertConnector(next, this.now().toISOString());
      return this.publicConnector(next);
    } catch (error) {
      const next = { ...current, status: 'error' as const, statusDetail: `IMAP connection failed: ${errorMessage(error)}` };
      this.db.upsertConnector(next, this.now().toISOString());
      return this.publicConnector(next);
    }
  }

  private async testCalDav(current: ConnectorInfo): Promise<ConnectorInfo> {
    if (!this.isConfigured('caldav', current)) {
      throw new AleError('NOT_CONFIGURED', 'Not configured — requires credentials.', 409);
    }
    const password = this.readSecret('caldav:password') ?? '';
    const auth = Buffer.from(`${current.config.user}:${password}`).toString('base64');
    try {
      const response = await this.fetchImpl(current.config.url, {
        method: 'PROPFIND',
        headers: { authorization: `Basic ${auth}`, depth: '0' },
        signal: AbortSignal.timeout(6000),
      });
      const ok = response.status === 207 || response.status === 200;
      const next = {
        ...current,
        status: ok ? ('ready' as const) : ('error' as const),
        statusDetail: ok
          ? 'Connection verified. Two-way sync is not included; local calendar and iCal export are available.'
          : `CalDAV returned HTTP ${response.status}.`,
      };
      this.db.upsertConnector(next, this.now().toISOString());
      return this.publicConnector(next);
    } catch (error) {
      const next = { ...current, status: 'error' as const, statusDetail: `CalDAV connection failed: ${errorMessage(error)}` };
      this.db.upsertConnector(next, this.now().toISOString());
      return this.publicConnector(next);
    }
  }

  private assertReadable(id: string): void {
    const connector = this.db.getConnector(id);
    if (!connector || connector.status === 'disabled' || !connector.permissions.read) {
      throw new AleError('FORBIDDEN', 'That connector cannot be read.', 403);
    }
  }

  private assertWritable(id: string): void {
    const connector = this.db.getConnector(id);
    if (!connector || connector.status === 'disabled' || !connector.permissions.write) {
      throw new AleError('FORBIDDEN', 'That connector cannot be changed.', 403);
    }
  }
}

export function calendarIcs(events: Array<{ id: string; title: string; startsAt: string; notes: string }>): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ALE AI//EN'];
  for (const event of events) {
    const stamp = event.startsAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    lines.push('BEGIN:VEVENT', `UID:${event.id}@ale-ai`, `DTSTART:${stamp}`, `SUMMARY:${escapeIcs(event.title)}`, `DESCRIPTION:${escapeIcs(event.notes)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function escapeIcs(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}
