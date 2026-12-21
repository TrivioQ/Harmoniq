// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

// The browser's address, as the dashboard tells the registry. The registry trusts the
// dashboard's `X-Forwarded-For` (TRUST_PROXY), so the dashboard must never pass on what a
// browser wrote there: it sends one address, the one its own proxies vouch for.

/** Anything with a case-insensitive `get`: `Headers`, `headers()`, `request.headers`. */
export interface HeaderSource {
  get(name: string): string | null;
}

const DEFAULT_HOPS = 1;
const MAX_HOPS = 10;

/**
 * How many proxies in front of the dashboard append to `X-Forwarded-For`
 * (`HARMONIQ_TRUSTED_PROXY_HOPS`, default 1: one ingress or load balancer). `0` means the
 * dashboard is reached directly, so nothing in the header can be trusted.
 */
export function trustedProxyHops(env: Record<string, string | undefined> = process.env): number {
  const raw = env.HARMONIQ_TRUSTED_PROXY_HOPS?.trim();
  if (!raw) return DEFAULT_HOPS;
  const hops = Number(raw);
  return Number.isInteger(hops) && hops >= 0 && hops <= MAX_HOPS ? hops : DEFAULT_HOPS;
}

const IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
// Hex groups and colons, optionally ending in an embedded IPv4; at most 39 characters
// (45 with an embedded IPv4). Shape only: the registry parses it again.
const IPV6 = /^(?=.*:.*:)[0-9a-f:]{2,39}$|^(?=.*:.*:)[0-9a-f:]{2,29}:\d{1,3}(?:\.\d{1,3}){3}$/i;

/**
 * One `X-Forwarded-For` entry as a bare address: brackets, an IPv6 zone and a port
 * (`1.2.3.4:5678`, `[::1]:443`, as some load balancers write) removed. Undefined when it
 * isn't an IP address.
 */
export function normalizeAddress(entry: string): string | undefined {
  let value = entry.trim();
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(value);
  if (bracketed) value = bracketed[1];
  else if (/^[\d.]+:\d{1,5}$/.test(value)) value = value.slice(0, value.lastIndexOf(':'));
  value = value.replace(/%[\w.-]+$/, '');
  if (IPV4.test(value)) return value;
  return IPV6.test(value) ? value.toLowerCase() : undefined;
}

/**
 * The client address from `X-Forwarded-For`: the entry the nearest of `hops` trusted
 * proxies appended (counting from the right), never one the browser could have written.
 * Undefined with no trusted proxies, a chain shorter than the proxies, or a bad entry.
 */
export function clientIp(
  forwardedFor: string | null | undefined,
  hops: number = trustedProxyHops()
): string | undefined {
  if (!forwardedFor || hops <= 0) return undefined;
  const entries = forwardedFor
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length < hops) return undefined;
  return normalizeAddress(entries[entries.length - hops]);
}

/**
 * Headers for a registry call made for the browser behind `source`: its address (one
 * entry, for per-IP limits, IP allowlists and the audit log) and its user agent (the
 * session list).
 */
export function upstreamHeaders(source: HeaderSource): Record<string, string> {
  const headers: Record<string, string> = {};
  const ip = clientIp(source.get('x-forwarded-for'));
  if (ip) headers['X-Forwarded-For'] = ip;
  const agent = source.get('user-agent');
  if (agent) headers['User-Agent'] = agent.slice(0, 500);
  return headers;
}
