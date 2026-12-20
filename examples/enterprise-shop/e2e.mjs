// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

// End-to-end evaluation of Harmoniq with a multi-micro-frontend shop.
//   node stack.mjs &   (registry on :4100)      node e2e.mjs [--only s3,s4]
// Writes results.json (every check + every observation). Exit code 1 if a check failed.
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createCdn } from './serve.mjs';
import { buildAll, writeRelease } from './remotes.mjs';
import { REGISTRY, CDN_PORT, api, raw, login, sleep, waitFor } from './lib.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const CLI = fileURLToPath(new URL('../../packages/cli/dist/index.mjs', import.meta.url));
const only = (process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? process.env.ONLY ?? '').split(',').filter(Boolean);

const results = { checks: [], notes: [] };
let section = '';
function check(name, ok, detail = '') {
  results.checks.push({ section, name, ok: !!ok, detail: String(detail) });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
/** An observation worth reporting that is not a pass/fail assertion (gap, quirk, surprise). */
function note(kind, text) { results.notes.push({ section, kind, text }); console.log(`  ⚑ [${kind}] ${text}`); }

const ws = `northwind-${Date.now().toString(36)}`;
const S = { ws }; // shared state
const cdn = createCdn({ port: CDN_PORT, origin: REGISTRY });
await cdn.listen();
const URL_OF = (m, v) => `${cdn.url}/${m}/${v}/index.js`;
const built = buildAll();

const MODULES = ['header', 'catalog', 'cart', 'recommendations', 'checkout'];
const deployBody = (m, v, env, extra = {}) => ({
  environment: env, version: v, url: URL_OF(m, v), integrity: built[`${m}@${v}`].integrity, commitSha: `sha-${m}-${v}`, ...extra,
});
const deploy = (m, v, env = 'production', extra = {}, token = S.owner) =>
  api('POST', `/api/workspaces/${ws}/modules/${m}/deploy`, token, deployBody(m, v, env, extra));
const manifest = (env = 'production', host = 'storefront', headers) =>
  raw('GET', `/api/manifest/${ws}/${host}/${env}`, null, undefined, headers).then((r) => r.json);
const versionsOf = (man) => Object.fromEntries(man.modules.map((m) => [m.name, m.version]));
// Async on purpose: the in-process CDN must keep answering while the CLI runs.
const cliWith = async (key, args) => {
  try {
    const r = await execFileAsync('node', [CLI, '--registry-url', REGISTRY, '--workspace', ws, '--api-key', key, ...args], { cwd: here });
    return { ok: true, out: `${r.stdout}${r.stderr}` };
  } catch (e) { return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`, code: e.code }; }
};
const cli = (...args) => cliWith(S.key, args);

let browser;
const hostUrl = (q = {}) => `${cdn.url}/?${new URLSearchParams({ registry: REGISTRY, workspace: ws, env: 'production', cdn: cdn.url, poll: '400', ...q })}`;
async function open(url, ctx) {
  const page = await (ctx ?? browser).newPage();
  page.errors = []; page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => document.body.dataset.state === 'ready', { timeout: 15_000 });
  return page;
}
const slots = (page) => page.evaluate(() => Object.fromEntries(Object.entries(window.__shop.slots).map(([k, v]) => [k, v.status === 'mounted' ? v.version : v.status])));
const events = (page) => page.evaluate(() => window.__shop.events);
const waitSlot = (page, slot, expected, ms = 8000) =>
  waitFor(`${slot} → ${expected}`, async () => (await slots(page))[slot] === expected, ms, 100).then(() => true, () => false);

async function run(id, title, fn) {
  if (only.length && !only.includes(id) && !['s1', 's2', 's3'].includes(id)) return;
  section = `${id} ${title}`;
  console.log(`\n▶ ${section}`);
  try { await fn(); } catch (e) { check(`${id} aborted`, false, e.message); }
}

// ---------------------------------------------------------------------------------------------
await run('s1', 'Workspace, host apps, modules, API keys', async () => {
  S.owner = await login(`owner-${ws}@example.com`);
  await api('POST', '/api/workspaces', S.owner, { name: 'Northwind', slug: ws });
  await api('POST', `/api/workspaces/${ws}/host-apps`, S.owner, { name: 'Storefront', slug: 'storefront', environments: ['staging', 'production'] });
  await api('POST', `/api/workspaces/${ws}/host-apps`, S.owner, { name: 'Admin Console', slug: 'admin-console', environments: ['staging', 'production'] });
  for (const m of MODULES) await api('POST', `/api/workspaces/${ws}/modules`, S.owner, { hostApp: 'storefront', name: m, slug: m });
  const w = await api('GET', `/api/workspaces/${ws}`, S.owner);
  check('two host apps created (plus auto "default")', w.hostApps.length >= 2, w.hostApps.map((h) => h.slug).join(','));
  if (w.hostApps.some((h) => h.slug === 'default')) note('quirk', 'A "default" host app is auto-created with every workspace even though the caller created their own host apps.');
  const k = await api('POST', `/api/workspaces/${ws}/api-keys`, S.owner, { name: 'ci', scopes: ['deploy:write'] });
  S.key = k.key; check('API key issued', /^hq_/.test(S.key));
});

await run('s2', 'Deploy v1 to staging+production, manifest delivery formats', async () => {
  for (const m of MODULES) { await deploy(m, '1.0.0', 'staging'); await deploy(m, '1.0.0', 'production'); }
  const man = await manifest();
  check('production manifest lists 5 modules @1.0.0', Object.values(versionsOf(man)).every((v) => v === '1.0.0') && man.modules.length === 5, JSON.stringify(versionsOf(man)));
  const r1 = await raw('GET', `/api/manifest/${ws}/storefront/production`);
  const etag = r1.headers.get('etag');
  const r2 = await raw('GET', `/api/manifest/${ws}/storefront/production`, null, undefined, { 'If-None-Match': etag });
  check('ETag / 304 supported', r2.status === 304, `etag=${etag} → ${r2.status}`);
  const im = await raw('GET', `/api/importmap/${ws}/storefront/production`);
  check('import map endpoint', im.ok && Object.keys(im.json.imports ?? {}).length === 5, JSON.stringify(im.json).slice(0, 120));
  check('import map carries SRI (integrity section)', !!im.json.integrity && Object.keys(im.json.integrity).length === 5);
  const nf = await raw('GET', `/api/federation-manifest/${ws}/storefront/production`);
  check('native federation manifest endpoint', nf.ok, JSON.stringify(nf.json).slice(0, 160));
  // the admin console has no modules yet
  const adm = await manifest('production', 'admin-console');
  check('admin-console host app has its own (empty) manifest', adm.modules.length === 0);
  const unknown = await raw('GET', `/api/manifest/${ws}/storefront/qa`);
  check('unknown environment → 404', unknown.status === 404, `HTTP ${unknown.status}`);
  const anon = await raw('GET', `/api/manifest/${ws}/storefront/production`);
  check('manifest is public (no auth)', anon.ok);
  note('security', 'Manifests (module URLs, versions, commit metadata, kill-switch reasons) are readable without authentication by anyone who knows or guesses workspace/host/env slugs.');
  check('manifest exposes commit metadata', JSON.stringify(man).includes('sha-header-1.0.0'), JSON.stringify(man.modules[0].metadata));
  const tPub = Date.now();
  const pub = await waitFor('published CDN copy', async () => (await fetch(`${REGISTRY}/static/manifests/${ws}/storefront/production.json`)).ok, 60000, 250).then(() => true, () => false);
  check('manifest published to storage (CDN copy)', pub, `${Date.now() - tPub} ms after the last deploy`);
  // is the CDN copy current, i.e. the same etag as the live manifest?
  const copy = await (await fetch(`${REGISTRY}/static/manifests/${ws}/storefront/production.json`)).json().catch(() => ({}));
  check('CDN copy matches the live manifest etag', copy.etag === (await manifest()).etag, `${copy.etag?.slice(0, 16)} vs ${(await manifest()).etag.slice(0, 16)}`);
});

// ---------------------------------------------------------------------------------------------
browser = await puppeteer.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true, args: ['--no-sandbox'] });

await run('s3', 'Host shell composes five micro frontends', async () => {
  const page = await open(hostUrl());
  const s = await slots(page);
  check('all five slots mounted @1.0.0', MODULES.every((m) => s[m] === '1.0.0'), JSON.stringify(s));
  check('manifest source is network', (await page.evaluate(() => document.body.dataset.source)) === 'network');
  await page.click('[data-add="Mouse"]'); await page.click('[data-add="Keyboard"]');
  const hdr = await page.$eval('[data-mfe=header] [data-role=count]', (e) => e.textContent);
  const cart = await page.$eval('[data-mfe=cart] [data-role=lines]', (e) => e.textContent);
  check('cross-MFE event bus: catalog → header + cart', hdr === 'Cart (2)' && cart === 'Mouse, Keyboard', `${hdr} | ${cart}`);
  check('no uncaught page errors', page.errors.length === 0, page.errors.join('|'));
  const tags = await page.evaluate(() => window.__shop.client.getTelemetryTags());
  check('telemetry tags carry module versions', tags['mf.catalog'] === '1.0.0' && tags['harmoniq.variant'] === 'stable', JSON.stringify(tags).slice(0, 200));
  S.page = page;
});

await run('s4', 'Live deploy and rollback reach an open page (no host rebuild/reload)', async () => {
  const page = S.page ?? (await open(hostUrl()));
  await page.evaluate(() => { window.__marker = 'same-page'; });
  await deploy('catalog', '1.1.0');
  check('catalog 1.1.0 appears on the open page', await waitSlot(page, 'catalog', '1.1.0'));
  check('page was not reloaded', (await page.evaluate(() => window.__marker)) === 'same-page');
  const t0 = Date.now();
  await api('POST', `/api/workspaces/${ws}/modules/catalog/rollback`, S.owner, { environment: 'production', previous: true });
  check('rollback (previous) reaches the page', await waitSlot(page, 'catalog', '1.0.0'), `${Date.now() - t0} ms`);
  await deploy('catalog', '1.1.0');
  await waitSlot(page, 'catalog', '1.1.0');
  const vers = await api('GET', `/api/workspaces/${ws}/modules/catalog/versions?environment=production`, S.owner);
  const list = Array.isArray(vers) ? vers : vers.items ?? vers.versions;
  check('append-only version history', list?.length >= 3, `${list?.length} entries: ${list?.map((v) => `${v.version}:${v.status}`).join(' ')}`);
  await api('POST', `/api/workspaces/${ws}/modules/catalog/rollback`, S.owner, { environment: 'production', version: '1.0.0' });
  check('rollback by version string', await waitSlot(page, 'catalog', '1.0.0'));
  const cartState = await page.evaluate(() => window.__shop.bus.state.cart.length);
  check('host state (cart) survives remote swaps', cartState === 2, `cart items=${cartState}`);
  const hdr = await page.$eval('[data-mfe=header] [data-role=count]', (e) => e.textContent);
  check('header still bound to bus after catalog swap', hdr === 'Cart (2)', hdr);
});

await run('s5', 'Promotion staging → production (same artifact)', async () => {
  await deploy('cart', '1.1.0', 'staging');
  const stg = await manifest('staging');
  check('staging runs cart 1.1.0, production still 1.0.0', versionsOf(stg).cart === '1.1.0' && versionsOf(await manifest()).cart === '1.0.0');
  const p = await api('POST', `/api/workspaces/${ws}/modules/cart/promote`, S.owner, { fromEnvironment: 'staging', toEnvironment: 'production' });
  const prod = await manifest();
  const m = prod.modules.find((x) => x.name === 'cart');
  check('promoted: same URL + integrity as staging', m.version === '1.1.0' && m.url === stg.modules.find((x) => x.name === 'cart').url && m.integrity === built['cart@1.1.0'].integrity);
  await api('POST', `/api/workspaces/${ws}/modules/cart/rollback`, S.owner, { environment: 'production', previous: true });
});

await run('s6', 'Kill switch', async () => {
  const page = S.page;
  await api('PUT', `/api/workspaces/${ws}/modules/recommendations/kill-switch`, S.owner, { environment: 'production', disabled: true, reason: 'INC-4711 bad data' });
  check('page shows disabled fallback', await waitSlot(page, 'recommendations', 'disabled'));
  const txt = await page.$eval('[data-fallback=recommendations]', (e) => e.textContent).catch(() => '');
  check('reason propagates to the host', /INC-4711/.test(txt), txt);
  const man = await manifest();
  const rec = man.modules.find((m) => m.name === 'recommendations');
  check('disabled module still listed with disabled=true', rec?.disabled === true, JSON.stringify(rec).slice(0, 160));
  check('other modules unaffected', (await slots(page)).catalog === '1.0.0');
  await api('PUT', `/api/workspaces/${ws}/modules/recommendations/kill-switch`, S.owner, { environment: 'production', disabled: false, reason: 'resolved' });
  check('re-enable restores the module', await waitSlot(page, 'recommendations', '1.0.0'));
});

await run('s7', 'Failure containment: bad releases', async () => {
  const page = S.page;
  // 7a runtime crash on mount
  await deploy('recommendations', '1.1.0');
  await waitFor('failure event', async () => (await events(page)).some((e) => /recommendations@1.1.0 FAILED/.test(e)), 8000).catch(() => {});
  let s = await slots(page);
  check('crash on mount: shell survives, last good version stays', s.recommendations === '1.0.0' && s.catalog === '1.0.0', JSON.stringify(s));
  check('error boundary logged the failure', (await events(page)).some((e) => /recommendations@1.1.0 FAILED.*crashed/.test(e)));
  // 7b syntax error
  await deploy('recommendations', '1.2.0');
  await waitFor('syntax failure', async () => (await events(page)).some((e) => /recommendations@1.2.0 FAILED/.test(e)), 8000).catch(() => {});
  s = await slots(page);
  check('unparseable bundle: shell survives', s.recommendations === '1.0.0' && s.header === '1.0.0', JSON.stringify(s));
  // health reporting from the page
  await sleep(1500);
  const h = await api('GET', `/api/workspaces/${ws}/modules/recommendations/health?environment=production`, S.owner).catch((e) => ({ err: e.message }));
  check('failed loads show up in module health', (h.sampleCount ?? 0) >= 1 || (h.stable?.sampleCount ?? 0) >= 1, JSON.stringify(h).slice(0, 300));
  note('gap', 'The SDK reports only load success/failure. A remote that loads fine but throws in mount() (version 1.1.0 here) is invisible to health unless the host calls client.reportModuleError itself; there is no automatic "mount/render error" signal, so auto-rollback alerts will not fire for it.');
  await api('POST', `/api/workspaces/${ws}/modules/recommendations/rollback`, S.owner, { environment: 'production', version: '1.0.0' });
  await sleep(800);
});

// ---------------------------------------------------------------------------------------------
// ---- scenarios, in order ----

const asUser = (uid, ctx) => manifest('production', 'storefront', { 'X-Harmoniq-User-Id': uid, ...(ctx && { 'X-Harmoniq-Context': JSON.stringify(ctx) }) });

await run('s8', 'Canary: sticky split, targeting, advance, abort, promote', async () => {
  const c = await deploy('catalog', '2.0.0', 'production', { canary: { trafficPercent: 50 } });
  check('canary deploy accepted (status canary)', c.status === 'canary', `${c.status} ${c.trafficPercent}%`);
  check('anonymous manifest stays stable', versionsOf(await manifest()).catalog === '1.0.0' || versionsOf(await manifest()).catalog === '1.1.0');
  const users = Array.from({ length: 60 }, (_, i) => `user-${i}`);
  const first = await Promise.all(users.map(async (u) => (await asUser(u)).modules.find((m) => m.name === 'catalog').version));
  const canaryN = first.filter((v) => v === '2.0.0').length;
  check('≈50% of 60 users land on canary', canaryN > 15 && canaryN < 45, `${canaryN}/60`);
  const second = await Promise.all(users.map(async (u) => (await asUser(u)).modules.find((m) => m.name === 'catalog').version));
  check('assignment is sticky per user', JSON.stringify(first) === JSON.stringify(second));
  // targeting
  await api('PUT', `/api/workspaces/${ws}/modules/catalog/canary`, S.owner, { environment: 'production', trafficPercent: 0, targeting: [{ attribute: 'plan', values: ['beta'] }] });
  const beta = (await asUser('someone', { plan: 'beta' })).modules.find((m) => m.name === 'catalog').version;
  const free = (await asUser('someone', { plan: 'free' })).modules.find((m) => m.name === 'catalog').version;
  check('targeting rule plan=beta gets canary at 0%', beta === '2.0.0' && free !== '2.0.0', `beta=${beta} free=${free}`);
  // browser: a beta user sees catalog 2.0.0, others do not
  const pBeta = await open(hostUrl({ user: 'qa-1', plan: 'beta' }));
  const pFree = await open(hostUrl({ user: 'qa-1', plan: 'free' }));
  check('browser: beta user runs canary catalog, others stable', (await slots(pBeta)).catalog === '2.0.0' && (await slots(pFree)).catalog !== '2.0.0', `${(await slots(pBeta)).catalog} / ${(await slots(pFree)).catalog}`);
  check('variant tag exposed to telemetry', (await pBeta.evaluate(() => window.__shop.client.getTelemetryTags()))['harmoniq.variant'] === 'canary');
  const cdnCopy = await (await fetch(`${REGISTRY}/static/manifests/${ws}/storefront/production.json`)).json();
  check('published CDN copy ignores canary (stable only)', cdnCopy.modules.find((m) => m.name === 'catalog').version !== '2.0.0');
  // advance & abort & promote
  const adv = await raw('POST', `/api/workspaces/${ws}/modules/catalog/canary/advance`, S.owner, { environment: 'production' });
  note('probe', `canary/advance on a manual (non-staged) canary → HTTP ${adv.status} ${JSON.stringify(adv.json).slice(0, 120)}`);
  await api('PUT', `/api/workspaces/${ws}/modules/catalog/canary`, S.owner, { environment: 'production', trafficPercent: 99 });
  const ab = await raw('POST', `/api/workspaces/${ws}/modules/catalog/canary/abort`, S.owner, { environment: 'production' });
  check('canary abort', ab.ok, `HTTP ${ab.status}`);
  const after = versionsOf(await asUser('user-1')).catalog;
  check('after abort everyone is on stable', after !== '2.0.0', after);
  // a fresh canary, then promote
  await deploy('catalog', '2.0.0', 'production', { canary: { trafficPercent: 10 } }).catch((e) => note('quirk', `re-deploying the aborted version 2.0.0 as canary: ${e.message.slice(0, 200)}`));
  const pr = await raw('POST', `/api/workspaces/${ws}/modules/catalog/canary/promote`, S.owner, { environment: 'production' });
  check('canary promote → 100%', pr.ok && versionsOf(await manifest()).catalog === '2.0.0', `HTTP ${pr.status}`);
  await api('POST', `/api/workspaces/${ws}/modules/catalog/rollback`, S.owner, { environment: 'production', version: '1.0.0' });
  S.pBeta = pBeta; await pFree.close();
});

await run('s9', 'Staged rollout (bands + health gate)', async () => {
  const r = await deploy('header', '1.1.0', 'production', { canary: { rollout: { bands: [{ percent: 5, holdMinutes: 1 }, { percent: 50, holdMinutes: 1 }, { percent: 100, holdMinutes: 0 }], gate: { maxErrorRate: 0.1, minSamples: 5 } } } }).catch((e) => e);
  check('staged rollout accepted', !(r instanceof Error), r instanceof Error ? r.message.slice(0, 200) : `${r.status} ${r.trafficPercent}%`);
  const adv = await raw('POST', `/api/workspaces/${ws}/modules/header/canary/advance`, S.owner, { environment: 'production' });
  check('manual advance to next band', adv.ok, `HTTP ${adv.status} ${JSON.stringify(adv.json).slice(0, 160)}`);
  const list = await api('GET', `/api/workspaces/${ws}/modules/header/versions?environment=production`, S.owner);
  const cur = (Array.isArray(list) ? list : list.items ?? list.versions).find((v) => v.status === 'canary');
  check('traffic widened after advance', cur?.trafficPercent === 50, `${cur?.trafficPercent}%`);
  await raw('POST', `/api/workspaces/${ws}/modules/header/canary/abort`, S.owner, { environment: 'production' });
  note('probe', 'The automatic band advance runs from a once-a-minute job (docs/features/progressive-delivery.md): a rollout with 1-minute holds cannot move faster than ~1 band/min and was not waited on here.');
});

await run('s10', 'Integrity (SRI) and dependency contract gate', async () => {
  // tampered bundle: hash recorded for the original, file served is different
  const t = writeRelease('header', '1.1.0', { tamper: true });
  await api('POST', `/api/workspaces/${ws}/modules/header/deploy`, S.owner, { environment: 'staging', version: '1.1.0-tampered', url: URL_OF('header', '1.1.0'), integrity: t.integrity });
  const stagingPage = await open(hostUrl({ env: 'staging' }));
  const sv = (await slots(stagingPage)).header;
  check('browser rejects a bundle whose bytes do not match the manifest hash', sv !== '1.1.0-tampered', `header slot = ${sv}`);
  if (sv === '1.1.0-tampered') note('security', 'The esm loaderMode preloads with an integrity hash but the actual import() still executed a tampered bundle: SRI is not enforced end-to-end for native ESM entries (the vite-mf example README admits the same for MF2 module entries).');
  console.log('    staging manifest header:', versionsOf(await manifest('staging')).header, '| page events:', JSON.stringify((await events(stagingPage)).filter((e) => /header/.test(e))));
  await stagingPage.close();
  writeRelease('header', '1.1.0'); // restore
  // bogus hash accepted at deploy time?
  const bogus = await raw('POST', `/api/workspaces/${ws}/modules/header/deploy`, S.owner, { environment: 'staging', version: '9.9.9', url: 'http://127.0.0.1:1/nothing.js', integrity: 'sha384-AAAA' });
  note('gap', `POST /deploy of an unreachable URL with a bogus hash → HTTP ${bogus.status}. Validation (reachability, hash, CORS, content type) always runs on dry runs but on real deploys only with HARMONIQ_VALIDATE_BUNDLES=1 (default off), and it refuses private/internal addresses with no allow-list, so it cannot be used for artifacts on an internal CDN or VPC bucket. A CI typo ships a manifest that 404s or fails SRI on every host.`);
  // dependency gate
  await api('PUT', `/api/workspaces/${ws}/host-apps/storefront`, S.owner, { sharedDependencies: { react: '^18.2.0' } }).catch(() => {});
  const hp = await raw('PATCH', `/api/workspaces/${ws}/host-apps/storefront`, S.owner, { sharedDependencies: { react: '^18.2.0' }, strictExposes: true });
  note('probe', `host app sharedDependencies PATCH → HTTP ${hp.status} ${JSON.stringify(hp.json).slice(0, 140)}`);
  const ok18 = await raw('POST', `/api/workspaces/${ws}/modules/cart/deploy`, S.owner, deployBody('cart', '1.1.0', 'production', { version: 'dep-ok', dependencies: { react: '^18.3.0' }, dryRun: true }));
  const bad19 = await raw('POST', `/api/workspaces/${ws}/modules/cart/deploy`, S.owner, deployBody('cart', '1.1.0', 'production', { version: 'dep-bad', dependencies: { react: '^19.0.0' }, dryRun: true }));
  check('compatible shared dependency passes the gate', ok18.ok, `HTTP ${ok18.status} ${JSON.stringify(ok18.json).slice(0, 160)}`);
  check('dry run reports the conflict (blockedByGate)', bad19.json?.validation?.blockedByGate === true, JSON.stringify(bad19.json?.validation?.dependencyConflicts));
  const real19 = await raw('POST', `/api/workspaces/${ws}/modules/cart/deploy`, S.owner, deployBody('cart', '1.1.0', 'production', { version: 'dep-bad', dependencies: { react: '^19.0.0' } }));
  check('real deploy with conflicting react ^19 vs host ^18 is blocked (422)', real19.status === 422, `HTTP ${real19.status} ${real19.json?.error?.message?.slice(0, 120)}`);
  const forced = await raw('POST', `/api/workspaces/${ws}/modules/cart/deploy`, S.owner, deployBody('cart', '1.1.0', 'production', { version: 'dep-bad', dependencies: { react: '^19.0.0' }, dryRun: true, force: true }));
  check('force overrides the gate (audit trail)', forced.ok, `HTTP ${forced.status}`);
  const deps = await raw('GET', `/api/workspaces/${ws}/host-apps/storefront/environments/production/dependencies`, S.owner);
  check('dependency report endpoint', deps.ok, JSON.stringify(deps.json).slice(0, 200));
});

await run('s11', 'RBAC, module-scoped keys, approvals, freeze, emergency bypass', async () => {
  const dev = await login(`dev-${ws}@example.com`); const viewer = await login(`viewer-${ws}@example.com`); const admin2 = await login(`admin2-${ws}@example.com`);
  const accept = async (email, role, token) => {
    const inv = await api('POST', `/api/workspaces/${ws}/invitations`, S.owner, { email, role });
    const tok = inv.token ?? inv.acceptUrl?.split(/[/?=]/).filter(Boolean).pop();
    if (!tok) { note('probe', `invitation response has no token in dev (keys: ${Object.keys(inv)}); acceptance requires the emailed link`); return false; }
    await api('POST', `/api/invitations/${tok}/accept`, token, {}); return true;
  };
  const okDev = await accept(`dev-${ws}@example.com`, 'developer', dev);
  const okViewer = await accept(`viewer-${ws}@example.com`, 'viewer', viewer);
  const okAdmin = await accept(`admin2-${ws}@example.com`, 'admin', admin2);
  check('members invited and accepted (developer, viewer, admin)', okDev && okViewer && okAdmin);
  if (!(okDev && okViewer && okAdmin)) return;
  S.dev = dev; S.admin2 = admin2;
  const v = await raw('POST', `/api/workspaces/${ws}/modules/cart/deploy`, viewer, deployBody('cart', '1.1.0', 'staging'));
  check('viewer cannot deploy', v.status === 403, `HTTP ${v.status}`);
  const vk = await raw('PUT', `/api/workspaces/${ws}/modules/cart/kill-switch`, viewer, { environment: 'production', disabled: true });
  check('viewer cannot flip the kill switch', vk.status === 403, `HTTP ${vk.status}`);
  const d = await raw('POST', `/api/workspaces/${ws}/modules/cart/deploy`, dev, deployBody('cart', '1.1.0', 'staging'));
  check('developer can deploy', d.ok, `HTTP ${d.status}`);
  // module ownership: only owners (when set) may deploy that module
  const members = await api('GET', `/api/workspaces/${ws}/members`, S.owner);
  const list = members.members ?? members;
  const devMember = list.find((m) => (m.user?.email ?? m.email) === `dev-${ws}@example.com`);
  await api('PUT', `/api/workspaces/${ws}/modules/checkout/owners`, S.owner, { memberIds: [list.find((m) => (m.user?.email ?? m.email) === `owner-${ws}@example.com`).id] });
  const own = await raw('POST', `/api/workspaces/${ws}/modules/checkout/deploy`, dev, deployBody('checkout', '1.0.0', 'staging', { version: '1.0.1' }));
  check('module ownership: non-owner developer blocked from "checkout"', own.status === 403, `HTTP ${own.status} ${own.json?.error?.message ?? ''}`);
  await api('PUT', `/api/workspaces/${ws}/modules/checkout/owners`, S.owner, { memberIds: [] });
  // scoped API key
  const mods = await api('GET', `/api/workspaces/${ws}/modules`, S.owner);
  const catalogId = (mods.modules ?? mods).find((m) => m.slug === 'catalog' && m.hostApp?.slug !== 'admin-console')?.id ?? (mods.modules ?? mods).find((m) => m.slug === 'catalog')?.id;
  const sk = await api('POST', `/api/workspaces/${ws}/api-keys`, S.owner, { name: 'catalog-team', scopes: ['deploy:write'], moduleIds: [catalogId] });
  const asKey = (m, body) => raw('POST', `/api/workspaces/${ws}/modules/${m}/deploy`, sk.key, body);
  const kOk = await asKey('catalog', deployBody('catalog', '1.1.0', 'staging'));
  const kNo = await asKey('cart', deployBody('cart', '1.1.0', 'staging', { version: '1.1.1' }));
  check('module-scoped CI key can deploy its own module', kOk.ok, `HTTP ${kOk.status}`);
  check('module-scoped CI key cannot deploy another team\'s module', kNo.status === 403, `HTTP ${kNo.status}`);
  // approvals
  const pol = await raw('PUT', `/api/workspaces/${ws}/host-apps/storefront/environments/production/approval-policy`, S.owner, { requiredApprovers: 1, eligibleRoles: ['admin', 'owner'], expiryHours: 24 });
  check('approval policy set on production', pol.ok, `HTTP ${pol.status} ${JSON.stringify(pol.json).slice(0, 120)}`);
  const pend = await raw('POST', `/api/workspaces/${ws}/modules/cart/deploy`, dev, deployBody('cart', '1.1.0', 'production'));
  check('developer deploy to production is held for approval (202)', pend.status === 202, `HTTP ${pend.status} ${JSON.stringify(pend.json).slice(0, 200)}`);
  check('production manifest unchanged while pending', versionsOf(await manifest()).cart === '1.0.0');
  const reqId = pend.json?.requestId ?? pend.json?.id ?? pend.json?.approvalRequestId;
  if (reqId) {
    const self = await raw('POST', `/api/workspaces/${ws}/approvals/${reqId}/approve`, dev, {});
    check('requester cannot approve own change', !self.ok, `HTTP ${self.status}`);
    const appr = await raw('POST', `/api/workspaces/${ws}/approvals/${reqId}/approve`, admin2, { comment: 'LGTM' });
    check('admin approves → change applied', appr.ok && versionsOf(await manifest()).cart === '1.1.0', `HTTP ${appr.status}`);
  }
  const ownerDeploy = await raw('POST', `/api/workspaces/${ws}/modules/cart/deploy`, S.owner, deployBody('cart', '1.0.0', 'production', { version: '1.0.0-hotfix' }));
  check('even the owner needs approval (or bypass) under the policy', ownerDeploy.status === 202, `HTTP ${ownerDeploy.status}`);
  const oid = ownerDeploy.json?.requestId ?? ownerDeploy.json?.id;
  if (oid) {
    const bp = await raw('POST', `/api/workspaces/${ws}/approvals/${oid}/bypass`, S.owner, { bypassJustification: 'Incident INC-4711: checkout cart totals wrong, need hotfix now' });
    check('emergency bypass with written justification', bp.ok, `HTTP ${bp.status} ${JSON.stringify(bp.json).slice(0, 140)}`);
  }
  // rollback / kill switch under approvals?
  const rb = await raw('POST', `/api/workspaces/${ws}/modules/cart/rollback`, dev, { environment: 'production', previous: true });
  note('probe', `developer rollback in an approval-gated environment → HTTP ${rb.status} ${JSON.stringify(rb.json).slice(0, 140)}`);
  const ks = await raw('PUT', `/api/workspaces/${ws}/modules/cart/kill-switch`, dev, { environment: 'production', disabled: true, reason: 'test' });
  note('probe', `developer kill switch in an approval-gated environment → HTTP ${ks.status}`);
  if (ks.ok) await raw('PUT', `/api/workspaces/${ws}/modules/cart/kill-switch`, dev, { environment: 'production', disabled: false });
  await api('DELETE', `/api/workspaces/${ws}/host-apps/storefront/environments/production/approval-policy`, S.owner);
  // freeze
  const fr = await raw('PUT', `/api/workspaces/${ws}/host-apps/storefront/environments/production/freeze`, S.owner, { reason: 'Black Friday code freeze' });
  check('environment freeze', fr.ok, `HTTP ${fr.status}`);
  const blocked = await raw('POST', `/api/workspaces/${ws}/modules/catalog/deploy`, S.owner, deployBody('catalog', '1.1.0', 'production'));
  check('deploy blocked during freeze', !blocked.ok, `HTTP ${blocked.status} ${blocked.json?.error?.message ?? ''}`);
  const kfz = await raw('PUT', `/api/workspaces/${ws}/modules/recommendations/kill-switch`, S.owner, { environment: 'production', disabled: true, reason: 'freeze test' });
  check('kill switch still works during freeze', kfz.ok, `HTTP ${kfz.status}`);
  await raw('PUT', `/api/workspaces/${ws}/modules/recommendations/kill-switch`, S.owner, { environment: 'production', disabled: false });
  const rfz = await raw('POST', `/api/workspaces/${ws}/modules/cart/rollback`, S.owner, { environment: 'production', previous: true });
  note('probe', `rollback during freeze → HTTP ${rfz.status} ${JSON.stringify(rfz.json).slice(0, 120)}`);
  await raw('DELETE', `/api/workspaces/${ws}/host-apps/storefront/environments/production/freeze`, S.owner);
  const after = await raw('POST', `/api/workspaces/${ws}/modules/catalog/deploy`, S.owner, deployBody('catalog', '1.1.0', 'production'));
  check('deploys resume after unfreeze', after.ok, `HTTP ${after.status}`);
  await api('POST', `/api/workspaces/${ws}/modules/catalog/rollback`, S.owner, { environment: 'production', version: '1.0.0' });
});

await run('s13', 'Observability: snapshots, diff, audit trail, history', async () => {
  const snaps = await raw('GET', `/api/manifest/${ws}/storefront/production/snapshots`, S.owner);
  const sl = snaps.json?.snapshots ?? snaps.json?.items ?? snaps.json;
  check('manifest snapshots recorded for every change', snaps.ok && Array.isArray(sl) && sl.length >= 5, `HTTP ${snaps.status}, ${sl?.length} snapshots`);
  note('probe', `snapshot list requires auth? anonymous → ${(await raw('GET', `/api/manifest/${ws}/storefront/production/snapshots`)).status}`);
  if (Array.isArray(sl) && sl.length >= 2) {
    const diff = await raw('GET', `/api/manifest/${ws}/storefront/production/diff?from=${sl[sl.length - 1].id}&to=${sl[0].id}`, S.owner);
    check('diff between two snapshots', diff.ok, JSON.stringify(diff.json).slice(0, 220));
  }
  const audit = await raw('GET', `/api/workspaces/${ws}/audit`, S.owner);
  const al = Array.isArray(audit.json) ? audit.json : audit.json?.entries ?? audit.json?.items ?? audit.json?.logs ?? audit.json?.events ?? Object.values(audit.json ?? {}).find(Array.isArray);
  check('audit log lists changes with actors', audit.ok && Array.isArray(al) && al.length > 15, `${al?.length} entries (keys ${Object.keys(audit.json ?? {})}); e.g. ${JSON.stringify(al?.[0] ?? null)?.slice(0, 160)}`);
  const ver = await raw('GET', `/api/workspaces/${ws}/audit/verify`, S.owner);
  check('audit hash chain verifies', ver.ok && (ver.json.valid ?? ver.json.ok ?? true) !== false, JSON.stringify(ver.json).slice(0, 160));
  const exp = await raw('GET', `/api/workspaces/${ws}/audit/export`, S.owner);
  check('audit export (SIEM)', exp.ok, `HTTP ${exp.status}, ${String(typeof exp.json === 'string' ? exp.json : JSON.stringify(exp.json)).length} bytes`);
  const ov = await raw('GET', `/api/workspaces/${ws}/health`, S.owner);
  check('workspace-wide health overview', ov.ok, JSON.stringify(ov.json).slice(0, 160));
  const m = await raw('GET', '/metrics');
  check('Prometheus /metrics is reachable', m.ok, `HTTP ${m.status}`);
  note('probe', `/metrics anonymous → HTTP ${m.status}`);
});

await run('s14', 'Webhooks and alerts / auto-rollback', async () => {
  const { createServer } = await import('node:http');
  const got = [];
  const srv = createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { got.push({ url: req.url, sig: req.headers['x-harmoniq-signature'] ?? req.headers['x-hub-signature-256'], body: b }); res.end('ok'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const wh = await raw('POST', `/api/workspaces/${ws}/webhooks`, S.owner, { url: `http://127.0.0.1:${port}/hook`, events: ['*'] });
  check('webhook to a receiver on a private/loopback address is accepted', wh.ok, `HTTP ${wh.status} ${JSON.stringify(wh.json).slice(0, 160)}`);
  if (!wh.ok) note('gap', 'Webhook (and bundle-validation) targets must be public addresses (SSRF guard) with no allow-list. Enterprises usually want deploy events to reach internal Slack bridges, Jenkins, ServiceNow or Argo behind the firewall; today those can only be reached through a public relay.');
  else {
    await deploy('checkout', '1.0.0', 'staging', { version: '1.0.0-wh' });
    await waitFor('webhook delivery', () => got.length > 0, 70000, 1000).catch(() => {});
    check('webhook delivered a signed event', got.length > 0 && !!got[0].sig, JSON.stringify(got[0] ?? {}).slice(0, 200));
  }
  srv.close();
  // alert → auto rollback, driven by synthetic health reports (the SDK does the same from browsers)
  await deploy('recommendations', '1.1.0', 'production'); // bad build goes live
  const rule = await raw('POST', `/api/workspaces/${ws}/alerts`, S.owner, { name: 'recs load failures', condition: 'load_success_rate', threshold: 0.9, windowMinutes: 5, minSamples: 5, cooldownMinutes: 1, action: 'auto_rollback', module: 'recommendations', environment: 'production' });
  check('alert rule with auto_rollback created', rule.ok, `HTTP ${rule.status} ${JSON.stringify(rule.json).slice(0, 160)}`);
  const hp = [];
  for (let i = 0; i < 8; i++) hp.push((await fetch(`${REGISTRY}/api/health/${ws}/storefront/production`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ events: [{ module: 'recommendations', version: '1.1.0', success: false, error: 'synthetic' }], client: 'e2e' }) })).status);
  check('health reports accepted (HTTP 202 ×8)', hp.every((c) => c === 202), hp.join(','));
  const t0 = Date.now();
  const left = await waitFor('auto rollback', async () => versionsOf(await manifest()).recommendations !== '1.1.0', 150000, 2000).then(() => true, () => false);
  const landed = versionsOf(await manifest()).recommendations;
  check('alert fired and rolled the bad version back automatically', left, `${Math.round((Date.now() - t0) / 1000)} s after the bad reports, landed on ${landed}`);
  check('auto-rollback lands on the last KNOWN-GOOD version (1.0.0)', landed === '1.0.0', `landed on ${landed}`);
  if (landed === '1.2.0') note('bug', '"Previous version" for auto-rollback (and `rollback --previous`) means the previously DEPLOYED row, not the last version that was healthy. After 1.2.0 (a syntax-error build) had been rolled back and 1.1.0 was redeployed, the alert rolled back to 1.2.0, a version already known to be broken. Rollback needs a "last known good" notion (e.g. skip versions that were themselves rolled back/auto-rolled-back, or let the alert rule pin a target).');
  note('probe', `Alerts are evaluated by a once-a-minute job; here the rollback landed ${Math.round((Date.now() - t0) / 1000)} s after the bad reports (worst case ≈ 60 s + the evaluation window). Good for an incident, but not instant.`);
});

await run('s15', 'Resilience: registry down, CDN down, overrides, env from query', async () => {
  const DEAD = 'http://127.0.0.1:65530';
  const ctxA = await browser.createBrowserContext();
  const warm = await open(hostUrl(), ctxA); // warms localStorage
  check('baseline load via CDN copy or registry', (await slots(warm)).catalog !== 'absent');
  const regDown = await open(hostUrl({ registry: DEAD }), ctxA);
  check('registry unreachable → still boots from CDN copy', (await slots(regDown)).header !== 'absent' && (await regDown.evaluate(() => document.body.dataset.source)) === 'network', `source=${await regDown.evaluate(() => document.body.dataset.source)}`);
  const bothDown = await open(hostUrl({ registry: DEAD, cdn: DEAD }), ctxA);
  const src = await bothDown.evaluate(() => document.body.dataset.source);
  check('registry + CDN unreachable → boots from the copy persisted in localStorage', src === 'persisted' && (await slots(bothDown)).header !== 'absent', `source=${src}`);
  const ctxB = await browser.createBrowserContext();
  const fresh = await open(hostUrl({ registry: DEAD, cdn: DEAD }), ctxB);
  const fs = await slots(fresh);
  check('first-ever visit with everything down → blank shell (host must bundle a fallback manifest)', Object.values(fs).every((v) => v === 'absent'), JSON.stringify(fs));
  note('gap', 'The SDK supports fallbackManifest, but nothing builds it into the host automatically: you must remember to run `harmoniq manifest pull` in the host build and keep it fresh, or a first-time visitor during a registry+CDN outage sees an empty shell.');
  // overrides
  const cat2 = (await manifest()).modules; // production catalog url (1.0.0)
  const ov = await open(hostUrl({ overrides: '1' }) + `&harmoniq-override=catalog@${encodeURIComponent(URL_OF('catalog', '2.0.0'))}`);
  check('?harmoniq-override loads a local build of one module', (await slots(ov)).catalog === 'override' && (await slots(ov)).header === '1.0.0', JSON.stringify(await slots(ov)));
  const ovTelemetry = await ov.evaluate(() => window.__shop.client.getTelemetryTags()['mf.catalog']);
  check('override is visible in telemetry tags', ovTelemetry === 'override', ovTelemetry);
  const noOv = await open(hostUrl({ overrides: '0' }) + `&harmoniq-override=catalog@${encodeURIComponent(URL_OF('catalog', '2.0.0'))}`);
  check('overrides ignored when allowOverrides=false (production hosts)', (await slots(noOv)).catalog !== '2.0.0');
  // env from query
  const stg = await open(hostUrl({ envq: '1' }) + '&harmoniq-env=staging');
  check('?harmoniq-env selects the environment', (await stg.evaluate(() => window.__shop.client.getEnvironment())) === 'staging');
  note('security', 'allowOverrides and environmentFromQuery are plain booleans in the host code. If a production build ships with them on, anyone can append ?harmoniq-override=header@https://evil.example/x.js and run arbitrary script in the user\'s session (no integrity). There is no registry-side allow-list of override origins and no CSP guidance in the SDK docs.');
  for (const p of [warm, regDown, bothDown, fresh, ov, noOv, stg]) await p.close();
});

await run('s16', 'CLI', async () => {
  const who = await cli('whoami'); check('cli whoami', who.ok, who.out.trim().split('\n')[0]);
  const doc = await cli('doctor', '--module', 'catalog', '--env', 'production', '--host', 'storefront'); note('probe', `cli doctor ok=${doc.ok}: ${doc.out.trim().split('\n').join(' | ').slice(0, 600)}`);
  const dry = await cli('deploy', '--module', 'cart', '--env', 'staging', '--release', '1.1.0-cli', '--url', URL_OF('cart', '1.1.0'), '--integrity', built['cart@1.1.0'].integrity, '--json');
  check('cli deploy by module slug', dry.ok, dry.out.slice(0, 200));
  const file = await cli('deploy', '--module', 'header', '--env', 'staging', '--release', '1.1.0-file', '--url', URL_OF('header', '1.1.0'), '--file', built['header@1.1.0'].file);
  check('cli deploy computes SRI from --file', file.ok, file.out.trim().split('\n').slice(-1)[0]);
  const pull = await cli('manifest', 'pull', '--env', 'production', '--host', 'storefront', '--out', `${here}/.data-fallback-manifest.json`);
  check('cli manifest pull (fallback manifest)', pull.ok, pull.out.trim().slice(0, 120));
  const cn = await cli('canary', '--help', '--module', 'catalog', '--env', 'production'); note('probe', `cli canary help ok=${cn.ok}: ${cn.out.trim().slice(0, 140)}`);
  const ak = await api('POST', `/api/workspaces/${ws}/api-keys`, S.owner, { name: 'gitops', scopes: ['admin'] });
  const imp = await cliWith(ak.key, ['import', '--out', `${here}/.harmoniq.yaml`, '--force']); check('cli import: workspace → harmoniq.yaml (GitOps)', imp.ok, imp.out.trim().slice(0, 140));
  const pl = await cliWith(ak.key, ['plan', '--file', `${here}/.harmoniq.yaml`]); check('cli plan right after import shows no drift', pl.ok && /no change|up to date|0 /i.test(pl.out), pl.out.trim().slice(0, 160));
  const val = await cli('validate', '--help'); check('cli validate command exists', val.ok || /validate/.test(val.out), val.out.slice(0, 80));
  const plan = await cli('plan', '--help'); check('cli plan/apply (workspace as code) exist', plan.ok || /plan/.test(plan.out));
  const noKey = (() => { try { return execFileSync('node', [CLI, '--registry-url', REGISTRY, '--workspace', ws, 'deploy', '--module', 'cart', '--env', 'staging', '--release', '9', '--url', 'http://x.test/a.js', '--integrity', 'sha384-AAAA'], { encoding: 'utf8', stdio: 'pipe' }); } catch (e) { return `${e.stderr}`; } })();
  check('cli without credentials fails with a clear message', /api key|login|credential/i.test(noKey), noKey.trim().slice(0, 120));
});

await run('s17', 'Multi-host-app and org-shared modules', async () => {
  // second host app gets its own module set
  await api('POST', `/api/workspaces/${ws}/modules`, S.owner, { hostApp: 'admin-console', name: 'audit-viewer', slug: 'audit-viewer' });
  await api('POST', `/api/workspaces/${ws}/modules/audit-viewer/deploy`, S.owner, { environment: 'production', version: '1.0.0', url: URL_OF('cart', '1.0.0'), integrity: built['cart@1.0.0'].integrity });
  const adm = await manifest('production', 'admin-console');
  check('admin-console manifest independent of storefront', adm.modules.length === 1 && adm.modules[0].name === 'audit-viewer', JSON.stringify(versionsOf(adm)));
  // organization + sharing
  const org = `org-${ws}`;
  const o = await raw('POST', '/api/orgs', S.owner, { name: 'Northwind Group', slug: org });
  check('organization created', o.ok, `HTTP ${o.status} ${JSON.stringify(o.json).slice(0, 120)}`);
  if (!o.ok) return;
  const ws2 = `${ws}-b`;
  await api('POST', '/api/workspaces', S.owner, { name: 'Northwind Retail B', slug: ws2 });
  await api('POST', `/api/workspaces/${ws2}/host-apps`, S.owner, { name: 'Portal', slug: 'portal', environments: ['production'] });
  const at1 = await raw('POST', `/api/orgs/${org}/workspaces/${ws}/attach`, S.owner, {}); const at2 = await raw('POST', `/api/orgs/${org}/workspaces/${ws2}/attach`, S.owner, {});
  check('both workspaces attached to the org', at1.ok && at2.ok, `HTTP ${at1.status}/${at2.status} ${JSON.stringify(at1.json).slice(0, 100)}`);
  const before = (await raw('GET', `/api/manifest/${ws2}/portal/production`)).json;
  const sh = await raw('PUT', `/api/workspaces/${ws}/modules/header/shared`, S.owner, { shared: true });
  check('module shared with the organization', sh.ok, `HTTP ${sh.status} ${JSON.stringify(sh.json).slice(0, 120)}`);
  const after = (await waitFor('shared module in sibling manifest', async () => { const m = (await raw('GET', `/api/manifest/${ws2}/portal/production`)).json; return m.modules?.length ? m : null; }, 10000).catch(() => (null)));
  check('sibling workspace manifest now contains the shared header', after?.modules?.some((m) => m.name === 'header' && m.shared), JSON.stringify(after?.modules?.map((m) => ({ n: m.name, v: m.version, shared: m.shared, owner: m.ownerWorkspace }))));
  note('design', `Org-shared modules are injected into the manifests of every sibling workspace's environment with the same name (${before.modules.length} → ${after?.modules?.length ?? '?'}); there is no per-consumer opt-in, version pinning or per-host-app targeting, so sharing "header" changes every consuming host the moment its owner deploys.`);
  const cons = await raw('GET', `/api/orgs/${org}/modules`, S.owner);
  check('org catalog lists shared modules', cons.ok, JSON.stringify(cons.json).slice(0, 160));
});

await run('s18', 'Previews, scheduled operations', async () => {
  const eph = await raw('POST', `/api/workspaces/${ws}/modules/catalog/deploy`, S.owner, deployBody('catalog', '2.0.0', 'pr-123', { ephemeral: { ttlHours: 2 } }));
  note('probe', `ephemeral preview deploy to a new env "pr-123" → HTTP ${eph.status} ${JSON.stringify(eph.json).slice(0, 200)}`);
  if (!eph.ok) {
    const p = await raw('PATCH', `/api/workspaces/${ws}`, S.owner, { allowEphemeralEnvironments: true });
    note('probe', `enable allowEphemeralEnvironments → HTTP ${p.status}`);
    const eph2 = await raw('POST', `/api/workspaces/${ws}/modules/catalog/deploy`, S.owner, deployBody('catalog', '2.0.0', 'pr-123', { ephemeral: { ttlHours: 2 } }));
    check('preview environment created on first deploy after enabling', eph2.ok, `HTTP ${eph2.status} ${JSON.stringify(eph2.json).slice(0, 200)}`);
  }
  const pm = await raw('GET', `/api/manifest/${ws}/storefront/pr-123`);
  if (!pm.ok) note('probe', `preview manifest at /storefront/pr-123 → HTTP ${pm.status}; env list: ${JSON.stringify((await api('GET', `/api/workspaces/${ws}`, S.owner)).hostApps.map((h) => [h.slug, h.environments?.map((e) => e.slug)]))}`);
  check('preview manifest holds only what was deployed to it', pm.ok && pm.json.modules.length === 1, `HTTP ${pm.status} ${pm.json?.modules?.map((m) => m.name)}`);
  note('gap', 'A preview environment is empty except for the module that triggered it, so the PR preview of one MFE does not contain the other four unless CI copies them (promote ×N). A "clone production into preview, then override one module" helper would remove that step.');
  // scheduled op
  const when = new Date(Date.now() + 5000).toISOString(); const tSched = Date.now() + 5000;
  const sc = await raw('POST', `/api/workspaces/${ws}/scheduled-operations`, S.owner, { runAt: when, description: 'header 1.1.0 at 5s', operation: { type: 'deploy', module: 'header', request: deployBody('header', '1.1.0', 'production') } });
  check('scheduled deploy accepted', sc.ok, `HTTP ${sc.status} ${JSON.stringify(sc.json).slice(0, 140)}`);
  const ran = await waitFor('scheduled op', async () => versionsOf(await manifest()).header === '1.1.0', 90000, 2000).then(() => true, () => false);
  const late = Math.round((Date.now() - tSched) / 1000);
  check('scheduled deploy executed', ran, ran ? `${late} s after its runAt` : 'did not run within 90 s');
  if (ran) note('probe', `Scheduled operations run on a once-a-minute tick: a deploy scheduled for +5 s took effect ${late} s after its runAt. Fine for planned releases; no second-level precision.`);
  await api('POST', `/api/workspaces/${ws}/modules/header/rollback`, S.owner, { environment: 'production', version: '1.0.0' }).catch(() => {});
});

await run('s19', 'Tenant isolation, immutability, concurrency, performance', async () => {
  // cross-tenant: a key of workspace A used against workspace B
  const other = `${ws}-x`;
  const t2 = await login(`other-${ws}@example.com`);
  await api('POST', '/api/workspaces', t2, { name: 'Other', slug: other });
  await api('POST', `/api/workspaces/${other}/host-apps`, t2, { name: 'S', slug: 'storefront' });
  await api('POST', `/api/workspaces/${other}/modules`, t2, { hostApp: 'storefront', name: 'header', slug: 'header' });
  const x = await raw('POST', `/api/workspaces/${other}/modules/header/deploy`, S.key, { environment: 'production', version: '1', url: 'http://x.test/a.js', integrity: 'sha384-AAAA' });
  check('API key of workspace A cannot deploy into workspace B', x.status === 403 || x.status === 401 || x.status === 404, `HTTP ${x.status}`);
  const xr = await raw('GET', `/api/workspaces/${other}`, S.owner);
  check('owner of A cannot read workspace B', xr.status === 403 || xr.status === 404, `HTTP ${xr.status}`);
  // immutability: same version, different artifact
  const a = await raw('POST', `/api/workspaces/${ws}/modules/checkout/deploy`, S.owner, deployBody('checkout', '1.0.0', 'staging', { version: 'imm-1' }));
  const b = await raw('POST', `/api/workspaces/${ws}/modules/checkout/deploy`, S.owner, { ...deployBody('checkout', '1.0.0', 'staging', { version: 'imm-1' }), url: URL_OF('cart', '1.0.0'), integrity: built['cart@1.0.0'].integrity });
  check('re-deploying an existing version number with a different artifact is rejected', a.ok && !b.ok, `first HTTP ${a.status}, second HTTP ${b.status} ${JSON.stringify(b.json).slice(0, 140)}`);
  if (b.ok) note('gap', 'The same version string can be deployed twice with a different URL/hash: versions are not immutable by number, so "1.0.0" in the audit log is ambiguous. (Rows are append-only, but nothing prevents re-using a label.)');
  // concurrent deploys (race): several rounds, each on a fresh module so there is an active version to supersede
  let worst = 0, rounds = [];
  for (let r = 0; r < 4; r++) {
    const slug = `race${r}`;
    await api('POST', `/api/workspaces/${ws}/modules`, S.owner, { hostApp: 'storefront', name: slug, slug });
    const dep = (v) => raw('POST', `/api/workspaces/${ws}/modules/${slug}/deploy`, S.owner, { environment: 'staging', version: v, url: URL_OF('cart', '1.0.0'), integrity: built['cart@1.0.0'].integrity });
    await dep('base');
    const par = await Promise.all(['c1', 'c2', 'c3', 'c4', 'c5'].map(dep));
    const entries = (await manifest('staging')).modules.filter((m) => m.name === slug);
    rounds.push(`${par.every((p) => p.ok) ? 'ok' : 'err'}:${entries.length}`);
    worst = Math.max(worst, entries.length);
  }
  check('concurrent deploys of one module leave exactly one active version (4 rounds × 5 parallel)', worst === 1, `entries in manifest per round: ${rounds.join(' ')}`);
  if (worst > 1) note('bug', `RACE: parallel deploys of one module to one environment can each end up "active", so the manifest lists the module several times (rounds: ${rounds.join(' ')}) and which version a host runs depends on array order. No row lock/advisory lock/partial unique index on (module, environment) WHERE status='active'. Triggers: CI retries, two pipelines, a scheduled operation racing a manual deploy.`);
  // manifest latency
  const times = [];
  for (let i = 0; i < 200; i++) { const t = performance.now(); await fetch(`${REGISTRY}/api/manifest/${ws}/storefront/production`); times.push(performance.now() - t); }
  times.sort((p, q) => p - q);
  const p50 = times[100], p99 = times[198];
  check('manifest cache-hit latency p99 < 50 ms (documented target)', p99 < 50, `p50=${p50.toFixed(1)} ms p99=${p99.toFixed(1)} ms (200 sequential local requests)`);
  // rate limit headers
  const rl = await raw('GET', `/api/manifest/${ws}/storefront/production`);
  note('probe', `rate limit on manifest reads: ${rl.headers.get('x-ratelimit-limit')}/min per client IP. Hosts behind one corporate NAT/proxy share that budget; polling every 1 s per user from 100 users behind one egress IP would exceed it (the SDK's ETag/304 doesn't avoid counting).`);
  // quotas / plans
  const usage = await raw('GET', `/api/workspaces/${ws}/usage`, S.owner);
  check('usage / quota endpoint', usage.ok, JSON.stringify(usage.json).slice(0, 160));
});

await run('s21', 'Delivery latency of the published (CDN) manifest under a burst of tenants', async () => {
  // The SDK reads the CDN copy first. That copy is written by a queue job, so a rollback or kill switch
  // reaches CDN-first hosts only once its publish job has run. 30 tenants each deploy once at the same moment.
  const N = 30;
  S.owner ??= await login(`owner-${ws}@example.com`);
  const tenants = [];
  for (let i = 0; i < N; i++) tenants.push(await (async () => {
    const tok = S.owner;
    const slug = `${ws}-burst${i}`;
    await api('POST', '/api/workspaces', tok, { name: `burst ${i}`, slug });
    await api('POST', `/api/workspaces/${slug}/host-apps`, tok, { name: 'S', slug: 'storefront', environments: ['production'] });
    await api('POST', `/api/workspaces/${slug}/modules`, tok, { hostApp: 'storefront', name: 'a', slug: 'a' });
    return { slug, tok };
  })());
  const t0 = Date.now();
  await Promise.all(tenants.map((t) => api('POST', `/api/workspaces/${t.slug}/modules/a/deploy`, t.tok, { environment: 'production', version: '1', url: URL_OF('cart', '1.0.0'), integrity: built['cart@1.0.0'].integrity })));
  const lag = [];
  await Promise.all(tenants.map(async (t) => {
    const live = (await raw('GET', `/api/manifest/${t.slug}/storefront/production`)).json.etag;
    await waitFor('copy', async () => { const r = await fetch(`${REGISTRY}/static/manifests/${t.slug}/storefront/production.json`); return r.ok && (await r.json()).etag === live; }, 180000, 500).catch(() => {});
    lag.push(Date.now() - t0);
  }));
  lag.sort((a, b) => a - b);
  const p50 = lag[Math.floor(N / 2)], max = lag[N - 1];
  check(`CDN copy current within 15 s for all ${N} simultaneous publishes`, max < 15000, `p50=${(p50 / 1000).toFixed(1)} s, max=${(max / 1000).toFixed(1)} s`);
  if (max >= 15000) note('bug', `PUBLISH QUEUE LAG: ${N} publishes queued together took ${(max / 1000).toFixed(0)} s to drain (p50 ${(p50 / 1000).toFixed(0)} s) although each job runs in ~0 ms. The manifest.publish worker is registered with pg-boss defaults (one job per poll, 2 s interval), i.e. ≈0.5 jobs/s per replica. Because the SDK is CDN-first, a rollback or kill switch reaches those hosts only after this lag (the registry itself is instant). Raise batchSize/localConcurrency, publish inline for the originating request, or have the SDK prefer the registry for freshness.`);
});

await run('s20', 'Same MFE used by two host apps', async () => {
  const dup = await raw('POST', `/api/workspaces/${ws}/modules`, S.owner, { hostApp: 'admin-console', name: 'header', slug: 'header' });
  check('same module slug can be created under a 2nd host app', dup.ok, `HTTP ${dup.status}`);
  const amb = await raw('POST', `/api/workspaces/${ws}/modules/header/deploy`, S.owner, deployBody('header', '1.0.0', 'staging', { dryRun: true }));
  check('slug-addressed deploy becomes ambiguous after that', amb.status === 409, `HTTP ${amb.status}`);
  note('gap', 'Sharing one MFE (e.g. header) between two host apps creates two independent modules with separate histories; once the slug exists twice, every slug-based API call and CLI command (deploy, rollback, kill-switch) fails with 409 "use the module id". Releasing once does not update both hosts.');
  if (dup.ok) await api('DELETE', `/api/workspaces/${ws}/modules/${dup.json.id}`, S.owner).catch(() => {});
});

await browser.close();
await cdn.close();
const failed = results.checks.filter((c) => !c.ok);
writeFileSync(`${here}/results.json`, JSON.stringify({ workspace: ws, ...results }, null, 2));
console.log(`\n${results.checks.length - failed.length}/${results.checks.length} checks passed; ${results.notes.length} observations`);
process.exit(failed.length ? 1 : 0);
