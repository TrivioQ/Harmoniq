// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

// "Builds" the micro frontends of the demo shop. Each release is a tiny ES module written to
// cdn/<module>/<version>/index.js (immutable, like a real CDN path) with its SRI hash.
// Teams normally use their own bundler (Vite, webpack…); the point here is the delivery.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const here = dirname(fileURLToPath(import.meta.url));
export const CDN_DIR = join(here, 'cdn');

/** Every release of every micro frontend. `kind`: ok | slow | throws (on mount) | syntax (fails to load). */
export const RELEASES = {
  header: [{ v: '1.0.0', color: '#1f2937' }, { v: '1.1.0', color: '#0f766e', note: 'adds search box' }],
  catalog: [
    { v: '1.0.0', color: '#2563eb' },
    { v: '1.1.0', color: '#2563eb', note: 'adds sale badge' },
    { v: '2.0.0', color: '#7c3aed', note: 'redesign (canary candidate)' },
  ],
  cart: [{ v: '1.0.0', color: '#b45309' }, { v: '1.1.0', color: '#b45309', note: 'free-shipping bar' }],
  recommendations: [
    { v: '1.0.0', color: '#be185d' },
    { v: '1.1.0', color: '#be185d', kind: 'throws' },
    { v: '1.2.0', color: '#be185d', kind: 'syntax' },
  ],
  checkout: [{ v: '1.0.0', color: '#15803d' }],
};

function source(name, r) {
  if (r.kind === 'syntax') return `export const mount = (el) => {  // oops: unterminated\n  el.textContent = ;\n`;
  return `// ${name}@${r.v}
const items = [['Keyboard', 79], ['Mouse', 39], ['Monitor', 249]];
export const meta = { name: '${name}', version: '${r.v}' };
export function mount(el, ctx) {
  ${r.kind === 'throws' ? `throw new Error('${name} ${r.v} crashed on mount (simulated bug)');` : ''}
  const box = document.createElement('section');
  box.dataset.mfe = '${name}'; box.dataset.version = '${r.v}';
  box.style.cssText = 'border:2px solid ${r.color};border-radius:8px;padding:10px;margin:6px 0';
  const title = '<b style="color:${r.color}">${name}</b> <small>v${r.v}${r.note ? ' · ' + r.note : ''}</small>';
  ${bodies[name]}
  el.replaceChildren(box);
  return { unmount() { off?.(); box.remove(); } };
}
let off;
`;
}

const bodies = {
  header: `const n = () => ctx.bus.state.cart.length;
  box.innerHTML = title + ' &nbsp; <span data-role="count"></span>';
  const draw = () => (box.querySelector('[data-role=count]').textContent = 'Cart (' + n() + ')');
  draw(); off = ctx.bus.on('cart:changed', draw);`,
  catalog: `box.innerHTML = title + '<ul>' + items.map(([n, p]) => '<li>' + n + ' $' + p + ' <button data-add="' + n + '">Add</button></li>').join('') + '</ul>';
  box.addEventListener('click', (e) => { const n = e.target.dataset?.add; if (n) ctx.bus.emit('cart:add', n); });`,
  cart: `box.innerHTML = title + '<div data-role="lines"></div>';
  const draw = () => (box.querySelector('[data-role=lines]').textContent = ctx.bus.state.cart.join(', ') || 'empty');
  draw(); off = ctx.bus.on('cart:changed', draw);`,
  recommendations: `box.innerHTML = title + '<div>Customers also bought: Webcam, Desk mat</div>';`,
  checkout: `box.innerHTML = title + '<button data-role="pay">Pay now</button>';
  box.querySelector('button').onclick = () => ctx.bus.emit('checkout:paid', ctx.bus.state.cart.length);`,
};

export function writeRelease(name, version, { tamper = false } = {}) {
  const r = RELEASES[name].find((x) => x.v === version);
  if (!r) throw new Error(`unknown release ${name}@${version}`);
  const dir = join(CDN_DIR, name, version);
  mkdirSync(dir, { recursive: true });
  const code = source(name, r);
  writeFileSync(join(dir, 'index.js'), code);
  const integrity = 'sha384-' + createHash('sha384').update(code).digest('base64');
  if (tamper) writeFileSync(join(dir, 'index.js'), code + '\n// tampered after the hash was recorded\n');
  return { name, version, file: join(dir, 'index.js'), integrity, dependencies: r.deps };
}

export function buildAll() {
  return Object.fromEntries(
    Object.entries(RELEASES).flatMap(([n, rs]) => rs.map((r) => [`${n}@${r.v}`, writeRelease(n, r.v)]))
  );
}
if (import.meta.url === `file://${process.argv[1]}`) console.log(Object.keys(buildAll()).join('\n'));
