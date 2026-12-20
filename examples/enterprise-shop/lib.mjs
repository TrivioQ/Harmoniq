// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

// Shared helpers for the end-to-end scenarios.
export const REGISTRY = (process.env.REGISTRY_URL ?? 'http://localhost:4100').replace(/\/$/, '');
export const CDN_PORT = Number(process.env.CDN_PORT ?? 5090);

export async function raw(method, path, token, body, headers = {}) {
  const res = await fetch(`${REGISTRY}${path}`, {
    method,
    headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, ok: res.ok, json, headers: res.headers };
}
export async function api(method, path, token, body, headers) {
  const r = await raw(method, path, token, body, headers);
  if (!r.ok) throw Object.assign(new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.json)}`), r);
  return r.json;
}
export async function login(email) {
  const r = await raw('POST', '/api/auth/dev/login', null, { email });
  if (!r.ok) throw new Error(`dev login failed: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.accessToken;
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(what, fn, timeoutMs = 15_000, every = 200) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await Promise.resolve(fn()).catch(() => undefined);
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(every);
  }
}
