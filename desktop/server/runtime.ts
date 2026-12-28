import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MascotState, ModelSettings, UiSettings } from '../shared/types';
import { AgentService } from './agent';
import { AuthService } from './auth';
import { BrowserService } from './browser';
import { Bus } from './bus';
import { ConnectorService } from './connectors';
import { AleDb } from './db';
import { DocumentService, buildSvg } from './documents';
import { GuardianService } from './guardian';
import { JobService } from './jobs';
import { DEFAULT_MODEL_SETTINGS, LiveModelClient, type ModelClient } from './models';
import { OsGateway } from './os';
import { PermissionService } from './permissions';
import { decryptSecret, encryptSecret } from './secrets';
import { Workspace } from './workspace';

export interface RuntimeOptions {
  dataDir: string;
  scheduler?: boolean;
  testMode?: boolean;
  allowLocalUrls?: boolean;
  modelClient?: ModelClient;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

const DEFAULT_UI: UiSettings = {
  language: 'en',
  theme: 'light',
  reducedMotion: false,
  readAloud: false,
  lanPairing: false,
};

export class AleRuntime {
  readonly dataDir: string;
  readonly testMode: boolean;
  readonly db: AleDb;
  readonly bus = new Bus();
  readonly auth: AuthService;
  readonly guardian: GuardianService;
  readonly permissions: PermissionService;
  readonly workspace: Workspace;
  readonly connectors: ConnectorService;
  readonly documents: DocumentService;
  readonly browser: BrowserService;
  readonly os: OsGateway;
  readonly model: ModelClient;
  readonly agent: AgentService;
  readonly jobs: JobService;
  readonly now: () => Date;
  readonly faults = { failWrites: 0 };
  mascot: { state: MascotState; mouthOpen: number } = { state: 'idle', mouthOpen: 0 };
  mascotHistory: MascotState[] = ['idle'];
  stopGeneration = 0;
  private timer: NodeJS.Timeout | null = null;
  private masterKey: Buffer;
  readonly fetchImpl: typeof fetch;

  constructor(options: RuntimeOptions) {
    this.dataDir = options.dataDir;
    this.testMode = Boolean(options.testMode);
    this.now = options.now ?? (() => new Date());
    this.fetchImpl = options.fetchImpl ?? fetch;
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.db = new AleDb(path.join(this.dataDir, 'ale.db'));
    this.auth = new AuthService(this.db);
    this.guardian = new GuardianService(this.db, this.now);
    this.permissions = new PermissionService(this.db, this.guardian, this.bus, this.now);
    this.workspace = new Workspace(path.join(this.dataDir, 'workspace'));
    this.masterKey = loadKey(this.dataDir);
    this.connectors = new ConnectorService(this.db, this.workspace, this.masterKey, this.now, this.fetchImpl);
    this.documents = new DocumentService(this.db, this.workspace, this.now);
    const allowLocal = options.allowLocalUrls ?? this.testMode;
    this.browser = new BrowserService(this.dataDir, this.bus, () => allowLocal || this.ui().lanPairing, this.fetchImpl);
    this.os = new OsGateway(this.workspace);
    this.model =
      options.modelClient ??
      new LiveModelClient(
        () => this.modelSettings(),
        (name) => this.getSecret(name),
        this.fetchImpl,
      );
    this.agent = new AgentService(this);
    this.jobs = new JobService(this);
    if (options.scheduler) {
      this.timer = setInterval(() => {
        void this.jobs.tick();
      }, 1000);
    }
  }

  setMascot(state: MascotState, mouthOpen = 0): void {
    this.mascot = { state, mouthOpen };
    this.mascotHistory.push(state);
    if (this.mascotHistory.length > 200) this.mascotHistory.shift();
    this.bus.emit({ type: 'mascot', state, mouthOpen });
  }

  modelSettings(): ModelSettings {
    return { ...DEFAULT_MODEL_SETTINGS, ...this.db.getSetting<Partial<ModelSettings>>('model', {}) };
  }

  saveModelSettings(patch: Partial<ModelSettings>): ModelSettings {
    const next = { ...this.modelSettings(), ...patch };
    this.db.setSetting('model', next);
    return next;
  }

  ui(): UiSettings {
    return { ...DEFAULT_UI, ...this.db.getSetting<Partial<UiSettings>>('ui', {}) };
  }

  saveUi(patch: Partial<UiSettings>): UiSettings {
    const next = { ...this.ui(), ...patch };
    this.db.setSetting('ui', next);
    return next;
  }

  setSecret(name: string, value: string): void {
    if (!value) {
      this.db.deleteSecret(name);
      return;
    }
    this.db.setSecret(name, encryptSecret(this.masterKey, value), this.now().toISOString());
  }

  getSecret(name: string): string | null {
    const packed = this.db.getSecret(name);
    if (!packed) return null;
    try {
      return decryptSecret(this.masterKey, packed);
    } catch {
      return null;
    }
  }

  hasSecret(name: string): boolean {
    return this.db.hasSecret(name);
  }

  async makeImage(prompt: string): Promise<{ path: string; source: string; detail: string }> {
    const key = this.getSecret('openai_api_key');
    if (key) {
      try {
        const response = await this.fetchImpl('https://api.openai.com/v1/images/generations', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify({ model: 'gpt-image-1', prompt, size: '1024x1024' }),
        });
        const json = (await response.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
        const b64 = json.data?.[0]?.b64_json;
        if (response.ok && b64) {
          const rel = `exports/image-${Date.now()}.png`;
          this.workspace.writeBytes(rel, Buffer.from(b64, 'base64'));
          this.db.addDocument(prompt.slice(0, 80), 'png', rel, this.now().toISOString());
          return { path: rel, source: 'openai', detail: 'Image saved from the configured provider.' };
        }
      } catch {
        // Fall back to a local illustration and say so.
      }
    }
    const rel = `exports/image-${Date.now()}.svg`;
    this.workspace.writeText(rel, buildSvg('ALE illustration', prompt));
    this.db.addDocument(prompt.slice(0, 80), 'svg', rel, this.now().toISOString());
    return {
      path: rel,
      source: 'local-svg',
      detail: key
        ? 'The image provider failed, so ALE AI saved a local SVG illustration instead.'
        : 'No image provider is configured, so ALE AI saved a local SVG illustration.',
    };
  }

  stop(reason: string): void {
    this.stopGeneration += 1;
    this.agent.abortAll();
    this.permissions.stopAll(reason);
    void this.browser.stop();
    this.setMascot('idle');
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.agent.abortAll();
    void this.browser.stop();
    this.db.close();
  }
}

function loadKey(dataDir: string): Buffer {
  const file = path.join(dataDir, 'master.key');
  if (!fs.existsSync(file)) {
    const key = crypto.randomBytes(32);
    fs.writeFileSync(file, key, { mode: 0o600 });
    return key;
  }
  const key = fs.readFileSync(file);
  if (key.length !== 32) throw new Error('ALE AI master key is damaged.');
  return key;
}
