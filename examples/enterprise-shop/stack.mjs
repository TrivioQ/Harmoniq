// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

// Starts a throwaway Harmoniq stack for this example: embedded Postgres + the registry
// (built output), on ports that do not collide with the repo defaults.
//   node stack.mjs            (Ctrl+C stops it)   PG_PORT=54331 REGISTRY_PORT=4100
// Postgres inherits the machine's time zone; the registry stores naive timestamps, so on a
// non-UTC machine health/alert windows silently go wrong (see FINDINGS.md). Force UTC here.
if (!process.env.KEEP_TZ) process.env.TZ = 'UTC';
import EmbeddedPostgres from 'embedded-postgres';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const dataDir = join(here, '.data', 'postgres');
const pgPort = Number(process.env.PG_PORT ?? 54331);
const port = Number(process.env.REGISTRY_PORT ?? 4100);
const password = 'password';
const log = (m) => console.log(`[stack] ${m}`);
if (process.argv.includes('--reset')) rmSync(join(here, '.data'), { recursive: true, force: true });

const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password, port: pgPort, persistent: true, onLog: () => {} });
const fresh = !existsSync(join(dataDir, 'PG_VERSION'));
if (fresh) await pg.initialise();
await pg.start();
const admin = pg.getPgClient();
await admin.connect();
for (const [role, extra] of [['harmoniq', 'CREATEDB'], ['harmoniq_app', '']]) {
  const { rowCount } = await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
  if (!rowCount) await admin.query(`CREATE USER ${role} WITH PASSWORD '${password}' ${extra}`);
}
if (!(await admin.query("SELECT 1 FROM pg_database WHERE datname='harmoniq'")).rowCount)
  await admin.query('CREATE DATABASE harmoniq OWNER harmoniq');
await admin.end();

const env = {
  ...process.env, NODE_ENV: 'development', PORT: String(port),
  DATABASE_URL: `postgresql://harmoniq_app:${password}@127.0.0.1:${pgPort}/harmoniq`,
  SYSTEM_DATABASE_URL: `postgresql://harmoniq:${password}@127.0.0.1:${pgPort}/harmoniq`,
  CACHE_ADAPTER: 'memory', STORAGE_ADAPTER: 'local', LOCAL_STORAGE_DIR: join(here, '.data', 'storage'), HARMONIQ_DEV_LOGIN: '1',
  JWT_SECRET: 'dev-local-only-jwt-secret-0123456789abcdef',
  REGISTRY_URL: `http://localhost:${port}`, WEB_ORIGIN: 'http://localhost:3000',
  ...(process.env.EXTRA_ENV ? JSON.parse(process.env.EXTRA_ENV) : {}),
};
delete env.REDIS_URL;
const sh = (args) => {
  const r = spawnSync('pnpm', args, { cwd: root, env, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`pnpm ${args.join(' ')} failed`);
};
sh(['--filter', '@harmoniq/db', 'exec', 'prisma', 'migrate', 'deploy']);
const srv = spawn('node', ['dist/index.js'], { cwd: join(root, 'apps/registry'), env, stdio: 'inherit' });
const stop = async () => { srv.kill('SIGINT'); await pg.stop().catch(() => {}); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
srv.on('exit', stop);
log(`registry on http://localhost:${port}`);
