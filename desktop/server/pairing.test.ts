import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './routes';
import { AleRuntime } from './runtime';
import { listLanAddresses } from './lan';

const servers: Array<{ close: () => void }> = [];
const dirs: string[] = [];

afterEach(() => {
  while (servers.length) servers.pop()?.close();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('LAN pairing flow', () => {
  it('pairs a remote client, accepts the bearer token, and rejects unauthenticated calls', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ale-pair-'));
    dirs.push(dataDir);
    const runtime = new AleRuntime({ dataDir, testMode: false, allowLocalUrls: true });
    runtime.guardian.setup({ profile: 'standard', pin: null, guardianName: 'Test' }, runtime.auth.localUser());
    runtime.saveUi({ lanPairing: true });
    const app = createApp(runtime);
    const port = 18000 + Math.floor(Math.random() * 1000);
    const server = serve({ fetch: app.fetch, port, hostname: '0.0.0.0' });
    servers.push(server);

    const lan = listLanAddresses()[0]?.address;
    const bases = [`http://127.0.0.1:${port}`];
    if (lan) bases.push(`http://${lan}:${port}`);

    for (const base of bases) {
      const health = await fetch(`${base}/api/health`);
      expect(health.status).toBe(200);

      const denied = await fetch(`${base}/api/meta`);
      if (base.includes('127.0.0.1')) {
        expect(denied.status).toBe(401);
      } else {
        expect(denied.status).toBe(401);
      }

      const issued = runtime.auth.issuePairCode(runtime.now());
      const paired = await fetch(`${base}/api/pair/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: ` ${issued.code.toLowerCase()} `, label: 'iPhone' }),
      });
      expect(paired.status).toBe(200);
      const body = (await paired.json()) as { token: string; deviceToken: string };
      expect(body.token).toBeTruthy();
      expect(body.deviceToken).toBe(body.token);

      const meta = await fetch(`${base}/api/meta`, { headers: { authorization: `Bearer ${body.token}` } });
      expect(meta.status).toBe(200);
      const goals = await fetch(`${base}/api/goals`, { headers: { authorization: `Bearer ${body.token}` } });
      expect(goals.status).toBe(200);
    }

    runtime.close();
  });

  it('blocks LAN clients while pairing is turned off', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ale-pair-off-'));
    dirs.push(dataDir);
    const runtime = new AleRuntime({ dataDir, testMode: false });
    runtime.saveUi({ lanPairing: false });
    const app = createApp(runtime);
    const port = 19000 + Math.floor(Math.random() * 1000);
    servers.push(serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }));
    const lan = listLanAddresses()[0]?.address;
    if (!lan) {
      runtime.close();
      return;
    }
    const blocked = await fetch(`http://${lan}:${port}/api/health`);
    expect(blocked.status).toBe(403);
    const payload = (await blocked.json()) as { error?: { code?: string } };
    expect(payload.error?.code).toBe('LAN_DISABLED');
    runtime.close();
  });
});
