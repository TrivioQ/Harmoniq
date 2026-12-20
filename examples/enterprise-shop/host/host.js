// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

// The host shell. It knows slot names only: no remote URL, no version. Everything comes from Harmoniq.
import { HarmoniqClient, EVENTS } from '/sdk/index.mjs';

const q = new URLSearchParams(location.search);
const SLOTS = ['header', 'catalog', 'cart', 'recommendations', 'checkout'];
const num = (k, d) => (q.get(k) ? Number(q.get(k)) : d);

// Tiny event bus shared with every remote (the only coupling between micro frontends).
const listeners = {};
const bus = {
  state: { cart: [], paid: 0 },
  on(e, f) { (listeners[e] ??= new Set()).add(f); return () => listeners[e].delete(f); },
  emit(e, p) {
    if (e === 'cart:add') { bus.state.cart.push(p); e = 'cart:changed'; }
    if (e === 'checkout:paid') bus.state.paid++;
    listeners[e]?.forEach((f) => f(p));
  },
};

const client = new HarmoniqClient({
  registryUrl: q.get('registry') ?? 'http://localhost:4100',
  workspaceSlug: q.get('workspace'),
  hostApp: q.get('host') ?? 'storefront',
  environment: q.get('env') ?? 'production',
  cdnBaseUrl: q.get('cdn') || undefined,
  userId: q.get('user') || undefined,
  context: q.get('plan') ? { plan: q.get('plan') } : undefined,
  allowOverrides: q.get('overrides') !== '0',
  environmentFromQuery: q.get('envq') ? 'harmoniq-env' : undefined,
  pollIntervalMs: num('poll', 1000),
  timeoutMs: 2000,
  reportHealth: q.get('health') === '0' ? false : { flushIntervalMs: 500 },
});

const slots = {}; // name -> { version, status, handle }
window.__shop = { slots, client, bus, events: [] };
const log = (e) => window.__shop.events.push(e);

async function render(name) {
  const el = document.getElementById(name);
  const mod = client.getModule(name);
  const cur = (slots[name] ??= { version: null, status: 'empty' });
  if (!mod || mod.disabled) {
    cur.handle?.unmount?.(); cur.handle = null;
    const why = mod?.disabled ? `switched off${mod.disabledReason ? ': ' + mod.disabledReason : ''}` : 'not in manifest';
    el.innerHTML = `<div class="err" data-fallback="${name}">${name} unavailable (${why})</div>`;
    Object.assign(cur, { version: null, status: mod?.disabled ? 'disabled' : 'absent' });
    return;
  }
  if (cur.version === mod.version && cur.status === 'mounted') return;
  try {
    const exports = await client.loadModule(name);
    cur.handle?.unmount?.();
    cur.handle = exports.mount(el, { bus, client });
    Object.assign(cur, { version: mod.version, status: 'mounted' });
    log(`${name}@${mod.version} mounted`);
  } catch (err) {
    // Error boundary: a broken remote must not take down the shell. Keep the last good one if any.
    log(`${name}@${mod.version} FAILED: ${err.message}`);
    if (cur.status !== 'mounted') {
      el.innerHTML = `<div class="err" data-fallback="${name}">${name} failed to load</div>`;
      Object.assign(cur, { version: null, status: 'failed' });
    }
    cur.lastError = err.message; cur.failedVersion = mod.version;
  }
}
const renderAll = () => Promise.all(SLOTS.map(render));

client.on(EVENTS.manifestUpdate, () => { renderAll().then(status); });
client.on(EVENTS.moduleDisabled, (d) => log(`moduleDisabled ${d.name}`));
client.on(EVENTS.manifestStale, (d) => log(`manifestStale ${d.source}`));
client.on(EVENTS.variantAssigned, (d) => log(`variant ${d.variant}`));

function status() {
  const m = client.getManifest();
  document.getElementById('status').textContent = JSON.stringify({
    source: client.getSource(), variant: client.getVariant(), env: client.getEnvironment(), etag: m?.etag?.slice(0, 18),
    modules: Object.fromEntries((m?.modules ?? []).map((x) => [x.name, x.version + (x.disabled ? ' (off)' : '')])),
    tags: client.getTelemetryTags(),
  }, null, 2);
  document.body.dataset.source = client.getSource() ?? '';
  document.body.dataset.variant = client.getVariant();
}

try { await client.init(); } catch (e) { log('init failed: ' + e.message); }
await renderAll(); status();
document.body.dataset.state = 'ready';
