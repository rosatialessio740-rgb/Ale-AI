import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { handleChat, type ChatEvent } from './chat';
import { looksLikeTask, planLocally } from './planner';
import { AleRuntime } from './runtime';
import type { ModelClient } from './models';
import { normalizeWebsite } from './urls';
import { resolveAppName } from './apps';

const runtimes: AleRuntime[] = [];

afterEach(() => {
  while (runtimes.length) {
    const runtime = runtimes.pop();
    runtime?.close();
    if (runtime) fs.rmSync(runtime.dataDir, { recursive: true, force: true });
  }
});

function readyModel(): ModelClient {
  return {
    async available() {
      return { ok: true, provider: 'ollama', model: 'qwen2.5:7b', detail: 'ready', models: ['qwen2.5:7b'], selectedInstalled: true };
    },
    async complete() {
      return 'Non posso aprire siti web o eseguire azioni sul tuo computer.';
    },
    async *stream() {
      yield 'Non posso aprire siti web o eseguire azioni sul tuo computer.';
    },
  };
}

function makeRuntime(): AleRuntime {
  const runtime = new AleRuntime({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ale-act-')),
    testMode: true,
    allowLocalUrls: true,
    modelClient: readyModel(),
    fetchImpl: async () =>
      new Response('<html><head><title>Example</title></head><body>Example page</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
  });
  runtimes.push(runtime);
  runtime.guardian.setup({ profile: 'standard', pin: null, guardianName: 'Test' }, runtime.auth.localUser());
  return runtime;
}

describe('Italian and English agent actions', () => {
  it('normalizes common site names and Windows app aliases', () => {
    expect(normalizeWebsite('youtube')).toBe('https://www.youtube.com');
    expect(normalizeWebsite('google.com')).toBe('https://google.com');
    expect(resolveAppName('blocco note')).toBe('notepad');
    expect(resolveAppName('calcolatrice')).toBe('calc');
  });

  it.each([
    ['apri youtube', 'browser.open', 'https://www.youtube.com'],
    ['apri google.com', 'browser.open', 'https://google.com'],
    ['cerca meteo roma', 'web.search', 'meteo roma'],
    ['apri blocco note', 'app.open', 'blocco note'],
    ['crea un file note.txt', 'file.write', 'note.txt'],
    ['open notepad', 'app.open', 'notepad'],
    ['search weather rome', 'web.search', 'weather rome'],
  ])('plans %s as a real tool instead of a refusal', (prompt, tool, target) => {
    expect(looksLikeTask(prompt)).toBe(true);
    const plan = planLocally(prompt, prompt.startsWith('apri') || prompt.startsWith('cerca') || prompt.startsWith('crea') ? 'it' : 'en');
    expect(plan?.steps[0]?.tool).toBe(tool);
    const args = plan?.steps[0]?.args ?? {};
    expect(JSON.stringify(args)).toContain(target);
  });

  it('asks for approval and does not fall through to a plain refusal', async () => {
    const runtime = makeRuntime();
    const pendingSeen: string[] = [];
    const events: ChatEvent[] = [];
    const chat = handleChat(runtime, runtime.auth.localUser(), { text: 'apri youtube' }, new AbortController().signal);
    const consume = (async () => {
      for await (const event of chat) events.push(event);
    })();
    const start = Date.now();
    while (!runtime.permissions.pending().length) {
      if (Date.now() - start > 4000) throw new Error('approval missing');
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    pendingSeen.push(runtime.permissions.pending()[0].actionType);
    runtime.permissions.resolve(runtime.permissions.pending()[0].id, 'approved', runtime.auth.localUser());
    await consume;
    expect(pendingSeen).toContain('browser_navigate');
    const reply = events.filter((event) => event.type === 'token').map((event) => (event.type === 'token' ? event.text : '')).join('');
    expect(reply).not.toMatch(/Non posso aprire siti/i);
    expect(reply).toMatch(/youtube|approv|Opened|browser/i);
  });

  it('creates a file only after Always Ask approval', async () => {
    const runtime = makeRuntime();
    const started = runtime.agent.start('crea un file note.txt', runtime.auth.agent());
    const start = Date.now();
    while (!runtime.permissions.pending().length) {
      if (Date.now() - start > 4000) throw new Error('approval missing');
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(runtime.workspace.exists('note.txt')).toBe(false);
    runtime.permissions.resolve(runtime.permissions.pending()[0].id, 'approved', runtime.auth.localUser());
    const run = await started.done;
    expect(run.status).toBe('done');
    expect(runtime.workspace.exists('note.txt')).toBe(true);
  });
});
