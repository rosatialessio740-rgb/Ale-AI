import fsModule from 'node:fs';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import QRCode from 'qrcode';
import { ACTION_TYPES, type ActionType, type PolicyMode } from '../shared/types';
import { matchTemplate, parseSpaceDef, SPACE_TEMPLATES, templateSpace } from '../shared/spaces';
import type { Actor } from './auth';
import { handleChat } from './chat';
import { calendarIcs } from './connectors';
import { AleError } from './errors';
import { OLLAMA_PRESETS, toModelStatus } from './models';
import type { AleRuntime } from './runtime';
import type { ExportFormat } from './documents';
import { FIREWALL_HINT, listLanAddresses, preferredLanHost } from './lan';

type AppEnv = { Variables: { actor: Actor } };

export function createApp(runtime: AleRuntime): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return origin;
        const allowed = new Set([
          'http://tauri.localhost',
          'https://tauri.localhost',
          'tauri://localhost',
          'http://localhost:1420',
          'http://127.0.0.1:1420',
          'http://127.0.0.1:47321',
        ]);
        if (
          allowed.has(origin) ||
          origin.startsWith('http://localhost') ||
          origin.startsWith('http://127.0.0.1') ||
          origin.startsWith('tauri://') ||
          origin.startsWith('http://tauri.localhost') ||
          origin.startsWith('https://tauri.localhost') ||
          origin.endsWith('.tauri.localhost')
        ) {
          return origin;
        }
        return '';
      },
      allowHeaders: ['authorization', 'content-type', 'x-ale-pin'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );

  app.onError((error, c) => {
    if (error instanceof AleError) {
      return c.json({ error: { code: error.code, message: error.message } }, error.status as 400);
    }
    console.error(error);
    return c.json({ error: { code: 'INTERNAL', message: 'Something went wrong.' } }, 500);
  });

  app.use('*', async (c, next) => {
    if (!isLoopback(c, runtime) && !runtime.ui().lanPairing) {
      throw new AleError('LAN_DISABLED', 'iPhone pairing is off. Turn on local-network pairing in ALE AI Settings on the computer.', 403);
    }
    await next();
  });

  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      name: 'ALE AI',
      version: '0.1.0',
      lanPairing: runtime.ui().lanPairing,
      addresses: listLanAddresses(),
      host: preferredLanHost(),
      port: Number(process.env.ALE_PORT || 47321),
    }),
  );

  app.post('/api/session/bootstrap', (c) => {
    if (!isLoopback(c, runtime)) {
      throw new AleError('FORBIDDEN', 'Bootstrap is only available on this computer.', 403);
    }
    return c.json({
      token: runtime.auth.uiToken,
      setupComplete: runtime.guardian.public().setupComplete,
      guardian: runtime.guardian.public(),
      ui: runtime.ui(),
    });
  });

  app.post('/api/pair/redeem', async (c) => {
    if (!isLoopback(c, runtime) && !runtime.ui().lanPairing) {
      throw new AleError('LAN_DISABLED', 'iPhone pairing is off. Turn on local-network pairing in ALE AI Settings on the computer.', 403);
    }
    const body = await c.req.json<{ code?: string; pairingCode?: string; label?: string; deviceName?: string }>();
    const ip = remoteIp(c, runtime);
    const code = (body.code ?? body.pairingCode ?? '').trim();
    const label = (body.label ?? body.deviceName ?? 'iPhone').trim() || 'iPhone';
    const result = runtime.auth.redeemPairCode(code, label, ip, runtime.now());
    return c.json({ ...result, deviceToken: result.token });
  });

  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/health' || c.req.path === '/api/session/bootstrap' || c.req.path === '/api/pair/redeem') {
      await next();
      return;
    }
    if (c.req.path === '/api/connectors/gmail/callback') {
      await next();
      return;
    }
    const actor = actorFrom(c, runtime);
    if (!actor) throw new AleError('UNAUTHORIZED', 'Sign in from this computer or pair a device.', 401);
    if (actor.kind === 'agent') throw new AleError('FORBIDDEN', 'The agent token cannot call the user API.', 403);
    c.set('actor', actor);
    await next();
  });

  app.get('/api/meta', (c) =>
    c.json({
      guardian: runtime.guardian.public(),
      ui: runtime.ui(),
      mascot: runtime.mascot,
      model: runtime.modelSettings(),
      secrets: {
        openai: runtime.hasSecret('openai_api_key'),
        anthropic: runtime.hasSecret('anthropic_api_key'),
        gemini: runtime.hasSecret('gemini_api_key'),
      },
    }),
  );

  app.post('/api/guardian/setup', async (c) => {
    const actor = actorOf(c);
    const body = await c.req.json<{
      profile: 'child' | 'teen' | 'standard';
      pin?: string | null;
      guardianName?: string;
      allowBrowser?: boolean;
      language?: 'en' | 'it';
    }>();
    return c.json(runtime.guardian.setup({
      profile: body.profile,
      pin: body.pin ?? null,
      guardianName: body.guardianName ?? '',
      allowBrowser: body.allowBrowser,
      language: body.language,
    }, actor));
  });

  app.get('/api/guardian', (c) => c.json(runtime.guardian.public()));

  app.post('/api/guardian', async (c) => {
    const body = await c.req.json<Record<string, unknown>>();
    return c.json(runtime.guardian.update(body, actorOf(c)));
  });

  app.post('/api/guardian/verify-pin', async (c) => {
    const body = await c.req.json<{ pin?: string }>();
    const ok = runtime.guardian.checkPin(body.pin ?? '');
    if (!ok) throw new AleError('BAD_PIN', 'That PIN is not correct.', 403);
    return c.json({ ok: true });
  });

  app.get('/api/permissions', (c) =>
    c.json({ pending: runtime.permissions.pending(), recent: runtime.permissions.listRequests() }),
  );

  app.post('/api/permissions/:id/resolve', async (c) => {
    const body = await c.req.json<{ decision?: 'approved' | 'rejected' | 'stopped' }>();
    if (body.decision !== 'approved' && body.decision !== 'rejected' && body.decision !== 'stopped') {
      throw new AleError('BAD_DECISION', 'Choose approve, reject, or stop.');
    }
    return c.json(runtime.permissions.resolve(c.req.param('id'), body.decision, actorOf(c)));
  });

  app.get('/api/permissions/rules', (c) => c.json(runtime.permissions.listRules()));

  app.put('/api/permissions/rules', async (c) => {
    const body = await c.req.json<{ actionType?: ActionType; mode?: PolicyMode }>();
    if (!body.actionType || !ACTION_TYPES.includes(body.actionType) || !body.mode) {
      throw new AleError('BAD_RULE', 'Choose an action and a mode.');
    }
    return c.json(runtime.permissions.updateRule(body.actionType, body.mode, actorOf(c)));
  });

  app.post('/api/stop', (c) => {
    runtime.stop('Emergency stop');
    return c.json({ ok: true });
  });

  app.get('/api/events', (c) => {
    return streamSSE(c, async (stream) => {
      const queue: string[] = [];
      let notify: (() => void) | null = null;
      const unsubscribe = runtime.bus.subscribe((event) => {
        queue.push(JSON.stringify(event));
        notify?.();
      });
      stream.onAbort(() => unsubscribe());
      await stream.writeSSE({
        data: JSON.stringify({ type: 'mascot', state: runtime.mascot.state, mouthOpen: runtime.mascot.mouthOpen }),
      });
      while (!stream.aborted) {
        if (queue.length === 0) {
          await Promise.race([
            stream.sleep(15000),
            new Promise<void>((resolve) => {
              notify = resolve;
            }),
          ]);
          notify = null;
          if (queue.length === 0 && !stream.aborted) {
            await stream.writeSSE({ event: 'ping', data: '{}' });
          }
          continue;
        }
        const next = queue.shift();
        if (next) await stream.writeSSE({ data: next });
      }
      unsubscribe();
    });
  });

  app.get('/api/conversations', (c) => c.json(runtime.db.listConversations()));

  app.post('/api/conversations', async (c) => {
    const body = await c.req.json<{ title?: string }>();
    return c.json(runtime.db.createConversation((body.title || 'New chat').slice(0, 80), runtime.now().toISOString()));
  });

  app.patch('/api/conversations/:id', async (c) => {
    const body = await c.req.json<{ title?: string }>();
    runtime.db.renameConversation(c.req.param('id'), (body.title || 'Chat').slice(0, 80), runtime.now().toISOString());
    return c.json(runtime.db.getConversation(c.req.param('id')));
  });

  app.delete('/api/conversations/:id', (c) => {
    runtime.db.deleteConversation(c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/conversations/:id/messages', (c) => c.json(runtime.db.listMessages(c.req.param('id'))));

  app.post('/api/chat', async (c) => {
    const actor = actorOf(c);
    const body = await c.req.json<{
      conversationId?: string;
      text?: string;
      attachments?: Array<{ name: string; mime: string; dataBase64: string }>;
    }>();
    const controller = new AbortController();
    return streamSSE(c, async (stream) => {
      stream.onAbort(() => controller.abort());
      try {
        for await (const event of handleChat(
          runtime,
          actor,
          { conversationId: body.conversationId, text: body.text ?? '', attachments: body.attachments },
          controller.signal,
        )) {
          await stream.writeSSE({ data: JSON.stringify(event) });
        }
      } catch (error) {
        const message = error instanceof AleError ? error.message : error instanceof Error ? error.message : 'Chat failed.';
        await stream.writeSSE({ data: JSON.stringify({ type: 'error', message }) });
      }
    });
  });

  app.get('/api/runs', (c) => c.json(runtime.db.listRuns()));
  app.get('/api/runs/:id', (c) => {
    const run = runtime.db.getRun(c.req.param('id'));
    if (!run) throw new AleError('NOT_FOUND', 'Run not found.', 404);
    return c.json(run);
  });

  app.post('/api/agent/runs', async (c) => {
    const body = await c.req.json<{ goal?: string; conversationId?: string }>();
    if (!body.goal?.trim()) throw new AleError('BAD_GOAL', 'Describe the task.');
    const started = runtime.agent.start(body.goal.trim(), actorOf(c), body.conversationId);
    return c.json({ runId: started.runId }, 202);
  });

  app.get('/api/memory', (c) => c.json(runtime.db.listMemory()));
  app.post('/api/memory', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ content?: string; kind?: 'fact' | 'preference' | 'note' }>();
    if (!body.content?.trim()) throw new AleError('BAD_MEMORY', 'Write the memory.');
    const now = runtime.now().toISOString();
    return c.json(
      runtime.db.addMemory({
        kind: body.kind ?? 'note',
        content: body.content.trim().slice(0, 2000),
        source: 'user',
        enabled: true,
        createdAt: now,
        updatedAt: now,
      }),
    );
  });
  app.patch('/api/memory/:id', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ content?: string; enabled?: boolean }>();
    runtime.db.updateMemory(c.req.param('id'), body, runtime.now().toISOString());
    return c.json({ ok: true });
  });
  app.delete('/api/memory/:id', (c) => {
    requireUser(actorOf(c));
    runtime.db.deleteMemory(c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/goals', (c) => c.json(runtime.db.listGoals()));
  app.post('/api/goals', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ title?: string; description?: string; milestones?: string[] }>();
    if (!body.title?.trim()) throw new AleError('BAD_GOAL', 'Name the goal.');
    const goal = runtime.db.addGoal(body.title.trim(), body.description ?? '', runtime.now().toISOString());
    for (const milestone of body.milestones ?? []) runtime.db.addMilestone(goal.id, milestone);
    return c.json(runtime.db.getGoal(goal.id));
  });
  app.patch('/api/goals/:id', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ title?: string; description?: string; status?: 'active' | 'paused' | 'done' }>();
    runtime.db.updateGoal(c.req.param('id'), body, runtime.now().toISOString());
    return c.json(runtime.db.getGoal(c.req.param('id')));
  });
  app.post('/api/goals/:id/milestones', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ title?: string }>();
    if (!body.title?.trim()) throw new AleError('BAD_MILESTONE', 'Name the milestone.');
    return c.json(runtime.db.addMilestone(c.req.param('id'), body.title.trim()));
  });
  app.patch('/api/milestones/:id', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ done?: boolean }>();
    runtime.db.setMilestoneDone(c.req.param('id'), Boolean(body.done), runtime.now().toISOString());
    return c.json({ ok: true });
  });

  app.get('/api/reminders', (c) => c.json(runtime.db.listReminders()));
  app.post('/api/reminders', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ title?: string; dueAt?: string }>();
    if (!body.title?.trim() || !body.dueAt) throw new AleError('BAD_REMINDER', 'Add a title and a time.');
    return c.json(runtime.db.addReminder(body.title.trim(), body.dueAt, runtime.now().toISOString()));
  });
  app.post('/api/reminders/:id/done', (c) => {
    requireUser(actorOf(c));
    runtime.db.markReminderDone(c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/notifications', (c) => c.json(runtime.db.listNotifications()));
  app.post('/api/notifications/:id/read', (c) => {
    runtime.db.markNotificationRead(c.req.param('id'));
    return c.json({ ok: true });
  });
  app.post('/api/notifications/read-all', (c) => {
    runtime.db.markAllNotificationsRead();
    return c.json({ ok: true });
  });

  app.get('/api/spaces/templates', (c) => c.json(SPACE_TEMPLATES));
  app.get('/api/spaces', (c) => c.json(runtime.db.listSpaces()));
  app.post('/api/spaces', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ template?: string; name?: string }>();
    if (!body.template) throw new AleError('BAD_SPACE', 'Choose a template.');
    const definition = templateSpace(body.template, body.name);
    return c.json(
      runtime.db.addSpace({
        name: definition.title,
        description: definition.subtitle,
        template: body.template,
        definition,
        now: runtime.now().toISOString(),
      }),
    );
  });
  app.post('/api/spaces/describe', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ description?: string }>();
    const description = body.description?.trim() ?? '';
    if (!description) throw new AleError('BAD_SPACE', 'Describe the space.');
    const availability = await runtime.model.available();
    const modelReady = availability.ok && (availability.provider !== 'ollama' || availability.selectedInstalled);
    if (modelReady) {
      const raw = await runtime.model.complete([
        {
          role: 'system',
          content:
            'Return JSON only for a space definition: {"version":1,"title":"","subtitle":"","blocks":[]}. Block types: stats, checklist, notes, meter, list, habits, savings, schedule.',
        },
        { role: 'user', content: description },
      ]);
      const stripped = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      const definition = parseSpaceDef(JSON.parse(stripped));
      return c.json(
        runtime.db.addSpace({
          name: definition.title,
          description: definition.subtitle,
          template: 'described',
          definition,
          now: runtime.now().toISOString(),
        }),
      );
    }
    const template = matchTemplate(description);
    if (!template) {
      throw new AleError(
        'NEED_MODEL',
        'Connect a model to build a custom space, or name a starter such as shopping list, homework tracker, or habit tracker.',
        409,
      );
    }
    const definition = templateSpace(template, description.slice(0, 80));
    return c.json(
      runtime.db.addSpace({
        name: definition.title,
        description: definition.subtitle,
        template,
        definition,
        now: runtime.now().toISOString(),
      }),
    );
  });
  app.patch('/api/spaces/:id', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ definition?: unknown }>();
    const definition = parseSpaceDef(body.definition);
    runtime.db.updateSpace(c.req.param('id'), definition, runtime.now().toISOString());
    return c.json(runtime.db.getSpace(c.req.param('id')));
  });
  app.delete('/api/spaces/:id', (c) => {
    requireUser(actorOf(c));
    runtime.db.deleteSpace(c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/connectors', (c) => c.json(runtime.connectors.list()));
  app.put('/api/connectors/:id', async (c) => {
    const body = await c.req.json<{
      permissions?: { read: boolean; write: boolean };
      config?: Record<string, string>;
      enabled?: boolean;
    }>();
    return c.json(runtime.connectors.update(c.req.param('id'), body, actorOf(c)));
  });
  app.post('/api/connectors/:id/test', async (c) => c.json(await runtime.connectors.test(c.req.param('id'), actorOf(c))));
  app.get('/api/connectors/filesystem/list', (c) => c.json(runtime.connectors.listFiles()));
  app.get('/api/connectors/notes', (c) => c.json(runtime.connectors.listNotes()));
  app.post('/api/connectors/notes', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ title?: string; content?: string }>();
    return c.json(runtime.connectors.writeNote(body.title ?? 'Note', body.content ?? ''));
  });
  app.get('/api/connectors/tasks', (c) => c.json(runtime.db.listTasks()));
  app.post('/api/connectors/tasks', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ title?: string }>();
    if (!body.title?.trim()) throw new AleError('BAD_TASK', 'Name the task.');
    return c.json(runtime.db.addTask(body.title.trim(), runtime.now().toISOString()));
  });
  app.patch('/api/connectors/tasks/:id', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ done?: boolean }>();
    runtime.db.setTaskDone(c.req.param('id'), Boolean(body.done));
    return c.json({ ok: true });
  });
  app.get('/api/connectors/calendar', (c) => c.json(runtime.db.listCalendarEvents()));
  app.post('/api/connectors/calendar', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ title?: string; startsAt?: string; notes?: string }>();
    if (!body.title?.trim() || !body.startsAt) throw new AleError('BAD_EVENT', 'Add a title and a start time.');
    return c.json(runtime.db.addCalendarEvent(body.title.trim(), body.startsAt, body.notes ?? '', runtime.now().toISOString()));
  });
  app.get('/api/connectors/calendar/export.ics', (c) => {
    const ics = calendarIcs(runtime.db.listCalendarEvents());
    return c.body(ics, 200, { 'content-type': 'text/calendar; charset=utf-8' });
  });
  app.post('/api/connectors/gmail/start', (c) => {
    requireUser(actorOf(c));
    const redirect = 'http://127.0.0.1:47321/api/connectors/gmail/callback';
    return c.json({ url: runtime.connectors.gmailAuthUrl(redirect) });
  });
  app.get('/api/connectors/gmail/callback', async (c) => {
    const code = c.req.query('code');
    if (!code) throw new AleError('BAD_CODE', 'Google did not return a code.');
    await runtime.connectors.finishGmail(code, 'http://127.0.0.1:47321/api/connectors/gmail/callback');
    return c.text('Gmail is connected. You can close this tab and return to ALE AI.');
  });

  app.get('/api/browser', (c) => c.json(runtime.browser.snapshot()));
  app.post('/api/browser/navigate', async (c) => {
    const body = await c.req.json<{ url?: string }>();
    if (!body.url) throw new AleError('BAD_URL', 'Enter a URL.');
    const request = runtime.permissions.propose(
      {
        actionType: 'browser_navigate',
        description: `Open ${body.url}`,
        reason: 'You asked ALE AI to open this page.',
        target: body.url,
        files: [],
        preview: body.url,
        consequences: 'ALE AI opens this page in its isolated browser session.',
        payload: { url: body.url },
      },
      actorOf(c),
    );
    return c.json(request);
  });
  app.post('/api/browser/execute', async (c) => {
    const body = await c.req.json<{ requestId?: string }>();
    const request = runtime.permissions.assertApproved(body.requestId ?? '');
    if (request.actionType !== 'browser_navigate' && request.actionType !== 'open_url') {
      throw new AleError('BAD_ACTION', 'That approval is not a browser navigation.');
    }
    const url = String(request.payload.url ?? request.target);
    return c.json(await runtime.browser.open(url));
  });
  app.post('/api/browser/act', async (c) => {
    const body = await c.req.json<{ requestId?: string; action?: 'click' | 'type'; selector?: string; value?: string }>();
    const request = runtime.permissions.assertApproved(body.requestId ?? '');
    if (request.actionType !== 'browser_interact') throw new AleError('BAD_ACTION', 'That approval is not a browser action.');
    if (body.action === 'click') return c.json(await runtime.browser.click(String(request.payload.selector ?? body.selector ?? '')));
    return c.json(
      await runtime.browser.type(String(request.payload.selector ?? ''), String(request.payload.value ?? '')),
    );
  });
  app.post('/api/browser/interact', async (c) => {
    const body = await c.req.json<{ action?: 'click' | 'type'; selector?: string; value?: string }>();
    const request = runtime.permissions.propose(
      {
        actionType: 'browser_interact',
        description: `${body.action ?? 'click'} ${body.selector ?? ''}`,
        reason: 'You asked ALE AI to interact with the open page.',
        target: runtime.browser.snapshot().url,
        files: [],
        preview: JSON.stringify(body),
        consequences: 'This clicks or types in the isolated browser session.',
        payload: { action: body.action ?? 'click', selector: body.selector ?? '', value: body.value ?? '' },
      },
      actorOf(c),
    );
    return c.json(request);
  });
  app.get('/api/browser/extract', async (c) => c.json(await runtime.browser.extract()));
  app.post('/api/browser/compare', async (c) => {
    const body = await c.req.json<{ urls?: string[] }>();
    const urls = body.urls ?? [];
    const request = runtime.permissions.propose(
      {
        actionType: 'browser_navigate',
        description: 'Compare pages',
        reason: 'You asked ALE AI to compare these pages.',
        target: urls.join(', '),
        files: [],
        preview: urls.join('\n'),
        consequences: 'ALE AI fetches each page and looks for prices.',
        payload: { urls },
      },
      actorOf(c),
    );
    return c.json(request);
  });
  app.post('/api/browser/compare/execute', async (c) => {
    const body = await c.req.json<{ requestId?: string }>();
    const request = runtime.permissions.assertApproved(body.requestId ?? '');
    const urls = Array.isArray(request.payload.urls) ? (request.payload.urls as string[]) : [];
    return c.json(await runtime.browser.compare(urls));
  });
  app.post('/api/browser/takeover', async (c) => {
    const body = await c.req.json<{ driving?: boolean }>();
    return c.json(runtime.browser.setUserDriving(Boolean(body.driving)));
  });
  app.post('/api/browser/stop', async (c) => c.json(await runtime.browser.stop()));
  app.get('/api/browser/screenshot', (c) => {
    const file = runtime.browser.screenshotPath();
    if (!runtime.browser.snapshot().hasScreenshot) throw new AleError('NOT_FOUND', 'No screenshot yet.', 404);
    const bytes = requireFs(file);
    return c.body(bytes, 200, { 'content-type': 'image/png' });
  });

  app.get('/api/documents', (c) => c.json(runtime.documents.list()));
  app.post('/api/documents/export', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ format?: ExportFormat; title?: string; body?: string }>();
    if (!body.format || !body.title) throw new AleError('BAD_EXPORT', 'Choose a format and a title.');
    return c.json(await runtime.documents.export({ format: body.format, title: body.title, body: body.body ?? '' }));
  });
  app.get('/api/documents/:id/download', (c) => {
    const doc = runtime.db.getDocument(c.req.param('id'));
    if (!doc) throw new AleError('NOT_FOUND', 'Document not found.', 404);
    const abs = runtime.workspace.resolve(doc.path);
    const bytes = requireFs(abs);
    return c.body(bytes, 200, {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${doc.path.split('/').pop()}"`,
    });
  });

  app.get('/api/models/status', async (c) => c.json(toModelStatus(await runtime.model.available())));
  app.get('/api/models/presets', (c) => c.json(OLLAMA_PRESETS));
  app.put('/api/settings/model', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<Record<string, unknown>>();
    return c.json(runtime.saveModelSettings(body));
  });
  app.put('/api/settings/ui', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<Record<string, unknown>>();
    return c.json(runtime.saveUi(body));
  });
  app.put('/api/settings/secret', async (c) => {
    requireUser(actorOf(c));
    const body = await c.req.json<{ name?: string; value?: string }>();
    const allowed = new Set(['openai_api_key', 'anthropic_api_key', 'gemini_api_key']);
    if (!body.name || !allowed.has(body.name)) throw new AleError('BAD_SECRET', 'Unknown secret.');
    runtime.setSecret(body.name, body.value ?? '');
    runtime.db.audit(runtime.now().toISOString(), 'user', 'secret_updated', { name: body.name });
    return c.json({ saved: Boolean(body.value) });
  });

  app.get('/api/jobs', (c) => c.json(runtime.db.listJobs()));
  app.post('/api/jobs', async (c) => {
    const body = await c.req.json<{ url?: string; title?: string; intervalMinutes?: number }>();
    if (!body.url) throw new AleError('BAD_JOB', 'Enter a URL to watch.');
    const request = runtime.permissions.propose(
      {
        actionType: 'browser_navigate',
        description: `Watch ${body.url}`,
        reason: 'You asked ALE AI to monitor this page in the background.',
        target: body.url,
        files: [],
        preview: body.url,
        consequences: 'ALE AI will fetch this page on a schedule and notify you if the text changes.',
        payload: { url: body.url, intervalMinutes: body.intervalMinutes ?? 60, title: body.title ?? body.url },
      },
      actorOf(c),
    );
    return c.json(request);
  });
  app.post('/api/jobs/execute', async (c) => {
    const body = await c.req.json<{ requestId?: string }>();
    const request = runtime.permissions.assertApproved(body.requestId ?? '');
    const job = runtime.db.addJob({
      kind: 'http-watch',
      title: String(request.payload.title ?? request.target),
      payload: { ...request.payload, approvalId: request.id },
      nextRunAt: runtime.now().toISOString(),
      now: runtime.now().toISOString(),
    });
    return c.json(job);
  });
  app.post('/api/jobs/:id/stop', (c) => {
    requireUser(actorOf(c));
    const job = runtime.db.getJob(c.req.param('id'));
    if (!job) throw new AleError('NOT_FOUND', 'Job not found.', 404);
    job.status = 'stopped';
    runtime.db.saveJob(job);
    return c.json(job);
  });

  app.post('/api/computer/actions', async (c) => {
    const body = await c.req.json<{ type?: string; target?: string; script?: string; shell?: 'bash' | 'powershell' }>();
    if (body.type === 'open_app') {
      return c.json(
        runtime.permissions.propose(
          {
            actionType: 'open_app',
            description: `Open ${body.target ?? ''}`,
            reason: 'You asked ALE AI to open this application.',
            target: body.target ?? '',
            files: [],
            preview: body.target ?? '',
            consequences: 'This starts an application on this computer.',
            payload: { type: 'open_app', target: body.target ?? '' },
          },
          actorOf(c),
        ),
      );
    }
    if (body.type === 'list_windows') {
      return c.json(
        runtime.permissions.propose(
          {
            actionType: 'list_windows',
            description: 'List open windows',
            reason: 'You asked ALE AI to list window titles.',
            target: 'windows',
            files: [],
            preview: 'List window titles',
            consequences: 'ALE AI reads the titles of open windows.',
            payload: { type: 'list_windows' },
          },
          actorOf(c),
        ),
      );
    }
    if (body.type === 'run_script') {
      return c.json(
        runtime.permissions.propose(
          {
            actionType: 'run_script',
            description: 'Run a script',
            reason: 'You asked ALE AI to run this script.',
            target: body.shell ?? 'bash',
            files: [],
            preview: body.script ?? '',
            consequences: 'This script runs as you and can read your files. Review every line.',
            payload: { type: 'run_script', script: body.script ?? '', shell: body.shell ?? 'bash' },
          },
          actorOf(c),
        ),
      );
    }
    throw new AleError('BAD_ACTION', 'Unknown computer action.');
  });

  app.post('/api/computer/execute', async (c) => {
    const body = await c.req.json<{ requestId?: string }>();
    const request = runtime.permissions.assertApproved(body.requestId ?? '');
    if (request.runId) throw new AleError('AGENT_OWNED', 'The agent run executes this approval itself.', 409);
    if (request.actionType === 'open_app') return c.json(await runtime.os.openApp(String(request.payload.target ?? '')));
    if (request.actionType === 'list_windows') return c.json(await runtime.os.listWindows());
    if (request.actionType === 'run_script') {
      return c.json(
        await runtime.os.runScript(
          String(request.payload.script ?? ''),
          (request.payload.shell as 'bash' | 'powershell') ?? 'bash',
          request.id,
        ),
      );
    }
    throw new AleError('BAD_ACTION', 'That approval is not a computer action.');
  });

  app.post('/api/reports', async (c) => {
    const body = await c.req.json<{ message?: string }>();
    if (!body.message?.trim()) throw new AleError('BAD_REPORT', 'Describe what happened.');
    const report = runtime.db.addReport(body.message.trim().slice(0, 4000), runtime.now().toISOString());
    runtime.db.audit(runtime.now().toISOString(), 'user', 'concern_reported', { id: report.id });
    return c.json({
      report,
      guidance:
        'This report stays on this computer. If someone may be in danger, talk to a parent, guardian, or local emergency services.',
    });
  });
  app.get('/api/reports', (c) => {
    requireUser(actorOf(c));
    return c.json(runtime.db.listReports());
  });

  app.post('/api/privacy/export', (c) => {
    requireUser(actorOf(c));
    return c.json(runtime.db.exportUserData());
  });
  app.post('/api/privacy/delete', (c) => {
    const actor = actorOf(c);
    requireUser(actor);
    if (runtime.guardian.public().pinSet && !actor.pinVerified) {
      throw new AleError('PIN_REQUIRED', 'Enter the guardian PIN to delete data.', 403);
    }
    runtime.db.deleteUserContent();
    runtime.db.audit(runtime.now().toISOString(), 'user', 'data_deleted', {});
    return c.json({ ok: true });
  });

  app.get('/api/pair/info', (c) => {
    requireUser(actorOf(c));
    return c.json(pairInfo(runtime));
  });

  app.post('/api/pair/codes', async (c) => {
    requireUser(actorOf(c));
    if (!runtime.ui().lanPairing) runtime.saveUi({ lanPairing: true });
    const issued = runtime.auth.issuePairCode(runtime.now());
    const info = pairInfo(runtime);
    const payload = `aleai://pair?host=${encodeURIComponent(info.host)}&port=${info.port}&code=${encodeURIComponent(issued.code)}`;
    const qrDataUrl = await QRCode.toDataURL(payload, { margin: 1, width: 240 });
    return c.json({ ...issued, ...info, qrDataUrl, payload });
  });

  app.get('/api/audit', (c) => {
    requireUser(actorOf(c));
    return c.json(runtime.db.listAudit());
  });

  app.get('/api/workspace', (c) => c.json(runtime.workspace.list('.')));

  return app;
}

function actorFrom(c: { req: { header: (name: string) => string | undefined; query: (name: string) => string | undefined } }, runtime: AleRuntime): Actor | null {
  const header = c.req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : (c.req.query('access_token') ?? '');
  const pin = c.req.header('x-ale-pin') ?? '';
  let pinVerified = false;
  if (pin) {
    try {
      pinVerified = runtime.guardian.checkPin(pin);
    } catch {
      pinVerified = false;
    }
  }
  return runtime.auth.actorFromToken(token, pinVerified);
}

function actorOf(c: { get: (key: string) => unknown }): Actor {
  return c.get('actor') as Actor;
}

function requireUser(actor: Actor): void {
  if (actor.kind !== 'user') throw new AleError('FORBIDDEN', 'This action is only available on the desktop app.', 403);
}

function isLoopback(c: Parameters<typeof getConnInfo>[0], runtime: AleRuntime): boolean {
  try {
    const address = getConnInfo(c).remote.address ?? '';
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  } catch {
    return runtime.testMode;
  }
}

function remoteIp(c: Parameters<typeof getConnInfo>[0], runtime: AleRuntime): string {
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return runtime.testMode ? 'test' : 'unknown';
  }
}

function pairInfo(runtime: AleRuntime) {
  const addresses = listLanAddresses();
  const port = Number(process.env.ALE_PORT || 47321);
  return {
    host: preferredLanHost(addresses),
    port,
    addresses,
    lanPairing: runtime.ui().lanPairing,
    firewallHint: FIREWALL_HINT,
    baseUrl: `http://${preferredLanHost(addresses)}:${port}`,
  };
}

function requireFs(file: string): ArrayBuffer {
  const bytes = fsModule.readFileSync(file);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
