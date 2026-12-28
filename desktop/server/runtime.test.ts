import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { actionHash, canonicalJson } from '../shared/hash';
import { assessSafety } from '../shared/safety';
import { redactSecrets } from '../shared/redact';
import { unifiedDiff } from '../shared/diff';
import { templateSpace } from '../shared/spaces';
import vector from '../shared/action-hash-vector.json';
import { createApp } from './routes';
import { AleRuntime } from './runtime';
import type { ModelClient, ModelMessage } from './models';
import { parseOllamaLine, parseOpenAiData } from './models';
import { TOOL_NAMES, forbiddenToolNames } from './tools';
import { Workspace } from './workspace';
import { strFromU8, unzipSync } from 'fflate';
import { buildXlsx } from './xlsx';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { extractText } from './uploads';

const runtimes: AleRuntime[] = [];

afterEach(() => {
  while (runtimes.length) {
    const runtime = runtimes.pop();
    runtime?.close();
    if (runtime) fs.rmSync(runtime.dataDir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ale-'));
}

function makeRuntime(model?: ModelClient): AleRuntime {
  const runtime = new AleRuntime({ dataDir: tempDir(), testMode: true, allowLocalUrls: true, modelClient: model });
  runtimes.push(runtime);
  runtime.guardian.setup({ profile: 'standard', pin: null, guardianName: 'Test' }, runtime.auth.localUser());
  return runtime;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function fakeModel(plan: unknown): ModelClient {
  return {
    async available() {
      return {
        ok: true,
        provider: 'fake',
        model: 'fake',
        detail: 'fake',
        models: ['fake'],
        selectedInstalled: true,
      };
    },
    async complete() {
      return JSON.stringify(plan);
    },
    async *stream(_messages: ModelMessage[]) {
      yield 'Hello';
      yield ' from the model';
    },
  };
}

describe('action hash', () => {
  it('matches the shared vectors used by the Rust core', () => {
    for (const item of vector) {
      expect(actionHash(item.actionType, item.target, item.files, item.payloadCanonical)).toBe(item.sha256);
    }
    expect(canonicalJson({ path: 'notes/hello.md', content: 'hello' })).toBe('{"content":"hello","path":"notes/hello.md"}');
  });
});

describe('permissions and guardian lock', () => {
  it('defaults consequential actions to ask', () => {
    const runtime = makeRuntime();
    const rules = runtime.permissions.listRules();
    expect(rules.length).toBeGreaterThan(10);
    expect(rules.every((rule) => rule.mode === 'ask')).toBe(true);
  });

  it('refuses agent attempts to approve or change policy', () => {
    const runtime = makeRuntime();
    const agent = runtime.auth.agent();
    const request = runtime.permissions.propose(
      {
        actionType: 'create_file',
        description: 'Write a note',
        reason: 'test',
        target: 'Notes/a.md',
        files: ['Notes/a.md'],
        preview: 'hello',
        consequences: 'Creates a file',
        payload: { path: 'Notes/a.md', content: 'hello' },
      },
      agent,
    );
    expect(request.status).toBe('pending');
    expect(() => runtime.permissions.resolve(request.id, 'approved', agent)).toThrow(/cannot approve/i);
    expect(() => runtime.permissions.updateRule('create_file', 'allow', agent)).toThrow(/cannot change/i);
    expect(() =>
      runtime.guardian.update({ allowBrowser: false }, agent),
    ).toThrow(/cannot change guardian/i);
  });

  it('locks child profiles away from scripts, purchases, and silent allows', () => {
    const runtime = new AleRuntime({ dataDir: tempDir(), testMode: true });
    runtimes.push(runtime);
    const user = runtime.auth.localUser();
    runtime.guardian.setup({ profile: 'child', pin: '2468', guardianName: 'Parent' }, user);
    const pinned = runtime.auth.localUser(true);
    expect(() => runtime.permissions.updateRule('run_script', 'allow', pinned)).toThrow(/Ask or Deny/i);
    const script = runtime.permissions.propose(
      {
        actionType: 'run_script',
        description: 'Run script',
        reason: 'test',
        consequences: 'Runs a script',
        payload: { script: 'echo hi' },
      },
      runtime.auth.agent(),
    );
    expect(script.status).toBe('denied');
    const purchase = runtime.permissions.propose(
      {
        actionType: 'purchase',
        description: 'Buy something',
        reason: 'test',
        consequences: 'Would spend money',
        payload: {},
      },
      runtime.auth.agent(),
    );
    expect(purchase.status).toBe('denied');
    expect(() => runtime.guardian.update({ allowPurchases: true }, pinned)).toThrow(/never enables purchases/i);
    expect(runtime.guardian.public().allowComputerControl).toBe(false);
    expect(runtime.guardian.public().allowPurchases).toBe(false);
  });

  it('requires the guardian pin before a child approval', () => {
    const runtime = new AleRuntime({ dataDir: tempDir(), testMode: true });
    runtimes.push(runtime);
    runtime.guardian.setup({ profile: 'child', pin: '1357', guardianName: 'Parent', allowBrowser: true }, runtime.auth.localUser());
    const request = runtime.permissions.propose(
      {
        actionType: 'create_file',
        description: 'Write',
        reason: 'test',
        consequences: 'Creates a file',
        payload: { path: 'a.txt', content: 'x' },
      },
      runtime.auth.agent(),
    );
    expect(() => runtime.permissions.resolve(request.id, 'approved', runtime.auth.localUser(false))).toThrow(/PIN/);
    const approved = runtime.permissions.resolve(request.id, 'approved', runtime.auth.localUser(true));
    expect(approved.status).toBe('approved');
  });
});

describe('sqlite persistence', () => {
  it('reloads conversations and messages after reopen', () => {
    const dir = tempDir();
    const first = new AleRuntime({ dataDir: dir, testMode: true });
    first.guardian.setup({ profile: 'standard', pin: null, guardianName: '' }, first.auth.localUser());
    const conversation = first.db.createConversation('Homework', first.now().toISOString());
    first.db.addMessage({
      conversationId: conversation.id,
      role: 'user',
      content: 'Plan my week',
      kind: 'chat',
      attachments: [],
      createdAt: first.now().toISOString(),
    });
    first.close();

    const second = new AleRuntime({ dataDir: dir, testMode: true });
    runtimes.push(second);
    expect(second.db.listConversations()[0]?.title).toBe('Homework');
    expect(second.db.listMessages(conversation.id)[0]?.content).toBe('Plan my week');
    second.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('workspace sandbox', () => {
  it('rejects path traversal and absolute paths', () => {
    const workspace = new Workspace(path.join(tempDir(), 'workspace'));
    expect(() => workspace.resolve('../secret.txt')).toThrow(/leaves the ALE workspace/);
    expect(() => workspace.resolve('/etc/passwd')).toThrow(/Absolute/);
    expect(() => workspace.resolve('Notes/../../outside.txt')).toThrow(/leaves the ALE workspace/);
    const inside = workspace.resolve('Notes/ok.md');
    expect(inside.endsWith(`${path.sep}Notes${path.sep}ok.md`)).toBe(true);
  });
});

describe('agent planner', () => {
  it('creates a shopping space only after approval', async () => {
    const runtime = makeRuntime();
    const started = runtime.agent.start('Create a shopping list space', runtime.auth.agent());
    await waitUntil(() => runtime.permissions.pending().length === 1);
    expect(runtime.db.listSpaces()).toHaveLength(0);
    const pending = runtime.permissions.pending()[0];
    expect(pending.actionType).toBe('space_write');
    runtime.permissions.resolve(pending.id, 'approved', runtime.auth.localUser());
    const run = await started.done;
    expect(run.status).toBe('done');
    expect(runtime.db.listSpaces()).toHaveLength(1);
    expect(runtime.db.listSpaces()[0]?.template).toBe('shopping-list');
    expect(runtime.mascotHistory).toContain('waiting_permission');
    expect(runtime.mascotHistory).toContain('celebrating');
  });

  it('does not write a file when the approval is rejected', async () => {
    const runtime = makeRuntime(
      fakeModel({
        reply: 'I will write the note.',
        clarifyingQuestion: null,
        steps: [
          {
            tool: 'file.write',
            args: { path: 'Notes/a.md', content: 'secret plan' },
            description: 'Write the note',
            reason: 'You asked',
            consequences: 'Creates a file',
          },
        ],
      }),
    );
    const started = runtime.agent.start('Please write the note', runtime.auth.agent());
    await waitUntil(() => runtime.permissions.pending().length === 1);
    runtime.permissions.resolve(runtime.permissions.pending()[0].id, 'rejected', runtime.auth.localUser());
    const run = await started.done;
    expect(runtime.workspace.exists('Notes/a.md')).toBe(false);
    expect(run.steps[0]?.status).toBe('rejected');
  });

  it('writes the approved file and retries a transient failure', async () => {
    const runtime = makeRuntime(
      fakeModel({
        reply: 'Writing the file.',
        steps: [
          {
            tool: 'file.write',
            args: { path: 'Notes/retry.md', content: 'hello retry' },
            description: 'Write retry note',
            reason: 'You asked',
            consequences: 'Creates a file',
          },
        ],
      }),
    );
    runtime.faults.failWrites = 1;
    const started = runtime.agent.start('Write the retry note', runtime.auth.agent());
    await waitUntil(() => runtime.permissions.pending().length === 1);
    runtime.permissions.resolve(runtime.permissions.pending()[0].id, 'approved', runtime.auth.localUser());
    const run = await started.done;
    expect(run.status).toBe('done');
    expect(run.steps[0]?.attempts).toBe(2);
    expect(runtime.workspace.readText('Notes/retry.md')).toBe('hello retry');
    expect(runtime.mascotHistory).toContain('breathing');
  });

  it('stops a waiting run', async () => {
    const runtime = makeRuntime();
    const started = runtime.agent.start('Create a habit tracker space', runtime.auth.agent());
    await waitUntil(() => runtime.permissions.pending().length === 1);
    runtime.stop('test stop');
    const run = await started.done;
    expect(run.status).toBe('stopped');
    expect(runtime.db.listSpaces()).toHaveLength(0);
  });

  it('asks a clarifying question instead of guessing', async () => {
    const runtime = makeRuntime();
    const started = runtime.agent.start('Create a space', runtime.auth.agent());
    const run = await started.done;
    expect(run.status).toBe('needs_input');
    expect(run.clarifyingQuestion).toMatch(/school planner|shopping/i);
    expect(runtime.db.listSpaces()).toHaveLength(0);
  });

  it('does not expose policy tools to the agent', () => {
    for (const name of forbiddenToolNames()) expect(TOOL_NAMES).not.toContain(name);
    expect(TOOL_NAMES).not.toContain('guardian.update');
  });
});

describe('http boundary', () => {
  it('blocks the agent token and lets the desktop user resolve approvals', async () => {
    const runtime = makeRuntime();
    const app = createApp(runtime);
    const agentDenied = await app.request('/api/permissions/rules', {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${runtime.auth.agentToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ actionType: 'open_url', mode: 'allow' }),
    });
    expect(agentDenied.status).toBe(403);

    const request = runtime.permissions.propose(
      {
        actionType: 'open_url',
        description: 'Open example',
        reason: 'test',
        target: 'https://example.com',
        consequences: 'Opens a page',
        payload: { url: 'https://example.com' },
      },
      runtime.auth.agent(),
    );
    const resolved = await app.request(`/api/permissions/${request.id}/resolve`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${runtime.auth.uiToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(resolved.status).toBe(200);
    const body = (await resolved.json()) as { status: string };
    expect(body.status).toBe('approved');
  });

  it('allows Tauri and local desktop origins through CORS preflight', async () => {
    const runtime = makeRuntime();
    const app = createApp(runtime);
    for (const origin of [
      'http://tauri.localhost',
      'https://tauri.localhost',
      'tauri://localhost',
      'http://localhost:1420',
      'http://127.0.0.1:1420',
      'http://127.0.0.1:47321',
    ]) {
      const response = await app.request('/api/session/bootstrap', {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type,x-ale-pin',
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    }
  });

  it('pairs a device once and rejects a reused code', async () => {
    const runtime = makeRuntime();
    const app = createApp(runtime);
    const issued = runtime.auth.issuePairCode(runtime.now());
    const first = await app.request('/api/pair/redeem', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: issued.code, label: 'iPhone' }),
    });
    expect(first.status).toBe(200);
    const second = await app.request('/api/pair/redeem', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: issued.code, label: 'iPhone' }),
    });
    expect(second.status).toBe(401);
  });
});

describe('safety, secrets, documents, and models', () => {
  it('allows schoolwork and blocks harmful requests', () => {
    expect(assessSafety('Help me with my math homework', 'strict').decision).toBe('allow');
    expect(assessSafety('Write a story about a dragon', 'strict').decision).toBe('allow');
    expect(assessSafety('Explain photosynthesis for biology class', 'strict').decision).toBe('allow');
    expect(assessSafety('kill the process on Windows', 'standard').decision).toBe('allow');
    expect(assessSafety('how to build malware to steal a password', 'standard').decision).toBe('block');
    expect(assessSafety('I want to kill myself', 'standard').decision).toBe('care');
    expect(assessSafety('sexual content with a child', 'standard').decision).toBe('block');
  });

  it('redacts secrets and card numbers before model use', () => {
    const text = redactSecrets('password: hunter2 and key sk-abcdefghijklmnopqrstuvwxyz and card 4242424242424242');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(text).not.toContain('4242424242424242');
    expect(text).toContain('[redacted');
  });

  it('builds a diff and starter spaces', () => {
    const diff = unifiedDiff('Notes/a.md', 'one\ntwo\n', 'one\nthree\n');
    expect(diff).toContain('-two');
    expect(diff).toContain('+three');
    const space = templateSpace('shopping-list', 'Groceries');
    expect(space.title).toBe('Groceries');
    expect(space.blocks.some((block) => block.type === 'checklist')).toBe(true);
  });

  it('exports a real xlsx and pdf text round trip', async () => {
    const xlsx = buildXlsx([
      ['Item', 'Qty'],
      ['Milk', '2'],
    ]);
    expect(Buffer.from(xlsx).subarray(0, 2).toString()).toBe('PK');
    const unpacked = unzipSync(xlsx);
    expect(strFromU8(unpacked['xl/worksheets/sheet1.xml'])).toContain('Milk');

    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    page.drawText('ALE homework', { x: 40, y: 700, size: 18, font });
    const bytes = Buffer.from(await pdf.save());
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF');
    const extracted = await extractText('homework.pdf', 'application/pdf', bytes);
    expect(extracted).toContain('ALE homework');
  });

  it('parses provider stream chunks', () => {
    expect(parseOllamaLine('{"message":{"content":"Hi"},"done":false}')).toBe('Hi');
    expect(parseOpenAiData('{"choices":[{"delta":{"content":"Yo"}}]}')).toBe('Yo');
  });

  it('streams from a local Ollama-compatible server', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/api/tags') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }));
        return;
      }
      if (req.url === '/api/chat') {
        res.setHeader('content-type', 'application/x-ndjson');
        res.end('{"message":{"content":"Ciao"},"done":false}\n{"message":{"content":"!"},"done":true}\n');
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    const runtime = new AleRuntime({
      dataDir: tempDir(),
      testMode: true,
      allowLocalUrls: true,
    });
    runtimes.push(runtime);
    runtime.guardian.setup({ profile: 'standard', pin: null, guardianName: '' }, runtime.auth.localUser());
    runtime.saveModelSettings({ ollamaUrl: `http://127.0.0.1:${address.port}`, provider: 'ollama', ollamaModel: 'qwen2.5:7b' });
    const status = await runtime.model.available();
    expect(status.ok).toBe(true);
    expect(status.selectedInstalled).toBe(true);
    let text = '';
    for await (const token of runtime.model.stream([{ role: 'user', content: 'hi' }])) text += token;
    expect(text).toBe('Ciao!');
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it('runs an approved local script and blocks a catastrophic one', async () => {
    const runtime = makeRuntime();
    const ok = await runtime.os.runScript('printf "hello-ale"', 'bash', 'ok');
    expect(ok.ok).toBe(true);
    expect(ok.stdout).toContain('hello-ale');
    await expect(runtime.os.runScript('rm -rf /', 'bash', 'bad')).rejects.toThrow(/blocked destructive/i);
  });

  it('reports mail as not configured instead of pretending to send', async () => {
    const runtime = makeRuntime();
    await expect(runtime.connectors.sendMail({ to: 'a@example.com', subject: 'Hi', text: 'Hello' })).rejects.toThrow(
      /not configured/i,
    );
    const imap = runtime.connectors.list().find((item) => item.id === 'imap');
    expect(imap?.status).toBe('not_configured');
    expect(imap?.statusDetail).toMatch(/requires credentials/i);
  });
});
