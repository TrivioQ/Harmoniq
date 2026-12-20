// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

// CDN stand-in on :5090.  /  → host/   /<module>/<version>/index.js → cdn/…   /sdk/* → @harmoniq/client build
// /manifests/* → registry's published manifests (last good copy kept if the registry is down)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const sdk = join(here, '..', '..', 'packages', 'client', 'dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' };

export function createCdn({ port = 5090, origin = 'http://localhost:4100' } = {}) {
  const state = { origin, hits: [] };
  const cache = new Map();
  const send = (res, code, body, ext, h = {}) => {
    res.writeHead(code, { 'Content-Type': types[ext] ?? 'text/plain', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', ...h });
    res.end(body);
  };
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    state.hits.push(path);
    try {
      if (path.startsWith('/manifests/')) {
        try {
          if (!state.origin) throw new Error('origin off');
          const up = await fetch(`${state.origin}/static${path}`, { cache: 'no-store' });
          if (up.status === 404) return send(res, 404, 'nf');
          const body = Buffer.from(await up.arrayBuffer());
          cache.set(path, body);
          return send(res, 200, body, '.json');
        } catch {
          const stale = cache.get(path);
          return stale ? send(res, 200, stale, '.json', { 'X-Cache': 'stale' }) : send(res, 502, 'origin down');
        }
      }
      const file = path.startsWith('/sdk/') ? join(sdk, path.slice(4))
        : /^\/(header|catalog|cart|recommendations|checkout)\//.test(path) ? join(here, 'cdn', path)
        : join(here, 'host', path.endsWith('/') ? `${path}index.html` : path);
      send(res, 200, await readFile(file), extname(file));
    } catch { send(res, 404, 'not found'); }
  });
  return { state, url: `http://localhost:${port}`, listen: () => new Promise((r) => server.listen(port, r)), close: () => new Promise((r) => server.close(r)) };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const cdn = createCdn({ port: Number(process.env.CDN_PORT ?? 5090), origin: process.env.REGISTRY_URL ?? 'http://localhost:4100' });
  await cdn.listen(); console.log(`CDN on ${cdn.url}`);
}
