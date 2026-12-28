import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './routes';
import { AleRuntime } from './runtime';
import { listLanAddresses, preferredLanHost } from './lan';

const dataDir = process.env.ALE_DATA_DIR || path.join(process.cwd(), 'data');
const runtime = new AleRuntime({
  dataDir,
  scheduler: true,
  testMode: false,
  allowLocalUrls: process.env.ALE_ALLOW_LOCAL_URLS === '1',
});
const app = createApp(runtime);

const dist = path.join(process.cwd(), 'dist');
if (process.env.ALE_SERVE_STATIC === '1' && fs.existsSync(dist)) {
  app.use('*', async (c, next) => {
    if (c.req.path.startsWith('/api')) return next();
    const requested = c.req.path === '/' ? '/index.html' : c.req.path;
    const safe = path.normalize(requested).replace(/^(\.\.[/\\])+/, '');
    const file = path.join(dist, safe);
    if (!file.startsWith(dist)) return c.text('Bad path', 400);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      return c.body(toArrayBuffer(fs.readFileSync(file)), 200, { 'content-type': mime(file) });
    }
    const index = path.join(dist, 'index.html');
    return c.body(toArrayBuffer(fs.readFileSync(index)), 200, { 'content-type': 'text/html; charset=utf-8' });
  });
}

const port = Number(process.env.ALE_PORT || 47321);
const hostname = process.env.ALE_HOST?.trim() || '0.0.0.0';

serve({ fetch: app.fetch, port, hostname }, (info) => {
  const addresses = listLanAddresses();
  const lan = preferredLanHost(addresses);
  console.log(`ALE AI runtime http://${info.address}:${info.port}`);
  console.log(`ALE AI loopback http://127.0.0.1:${info.port}`);
  if (addresses.length) {
    console.log(`ALE AI LAN http://${lan}:${info.port}`);
    for (const item of addresses) console.log(`ALE AI LAN candidate ${item.address} (${item.name})`);
  } else {
    console.log('ALE AI found no LAN IPv4 address. iPhone pairing needs Wi-Fi or Ethernet.');
  }
});

function toArrayBuffer(bytes: Buffer): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function mime(file: string): string {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8';
  if (file.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.png')) return 'image/png';
  if (file.endsWith('.json')) return 'application/json';
  if (file.endsWith('.woff2')) return 'font/woff2';
  if (file.endsWith('.ico')) return 'image/x-icon';
  if (file.endsWith('.map')) return 'application/json';
  return 'application/octet-stream';
}

function shutdown(): void {
  runtime.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
