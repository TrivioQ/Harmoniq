// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { cookies, headers as requestHeaders } from 'next/headers';
import type { MeResponse } from '@harmoniq/core/dist/schemas/AuthSchemas';
import { upstreamHeaders } from './clientIp';
import { getRegistryUrl } from './env';
import { ACCESS_COOKIE } from './session';

// Server-only: the dashboard reads and writes data exclusively through the registry API,
// which owns authorization, audit and tenant isolation.

export class RegistryError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'RegistryError';
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Bearer token; omit for unauthenticated endpoints (sign-in, setup). */
  token?: string;
}

/**
 * The browser's address (one entry, as this dashboard's proxies vouch for it) and user
 * agent, so the registry's per-IP limits, IP allowlists, audit log and session list see
 * users rather than this server. Never the browser's own `X-Forwarded-For` (H-2).
 */
async function clientHeaders(): Promise<Record<string, string>> {
  try {
    return upstreamHeaders(await requestHeaders());
  } catch {
    return {}; // outside a request (e.g. build time)
  }
}

export async function registryFetch<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(await clientHeaders()),
  };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;

  const res = await fetch(`${getRegistryUrl()}${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    cache: 'no-store',
  });

  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new RegistryError(
      res.status,
      data?.error?.code ?? 'UNKNOWN',
      data?.error?.message ?? `Registry request failed (${res.status})`
    );
  }
  return data as T;
}

/** Calls the registry as the signed-in user (session cookie → bearer token). */
export async function authedFetch<T>(path: string, opts: Omit<RequestOptions, 'token'> = {}) {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) throw new RegistryError(401, 'UNAUTHORIZED', 'Not signed in');
  return registryFetch<T>(path, { ...opts, token });
}

/** The signed-in user and their workspaces, or null when there is no valid session. */
export async function getMe(): Promise<MeResponse | null> {
  try {
    return await authedFetch<MeResponse>('/api/me');
  } catch (err) {
    if (err instanceof RegistryError && err.status === 401) return null;
    throw err;
  }
}
