// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// L-9: "Download your data" and "Delete your account" on the account page.
const jar = new Map<string, string>();
const setCookie = vi.fn((name: string, value: string) => jar.set(name, value));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: setCookie,
  }),
  headers: async () =>
    new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7', 'user-agent': 'Test/1.0' }),
}));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));

const { GET: exportData } = await import('../app/api/account-export/route');
const { deleteAccountAction } = await import('../app/[locale]/account/actions');

const REGISTRY = 'http://registry.test';

describe('account data (L-9)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    process.env.REGISTRY_URL = REGISTRY;
    delete process.env.HARMONIQ_TRUSTED_PROXY_HOPS;
    jar.clear();
    jar.set('hq_session', 'access-token');
    jar.set('hq_refresh', 'refresh-token');
    setCookie.mockClear();
    redirect.mockClear();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('downloads the export with the session and the vouched-for address only', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ profile: { email: 'a@example.com' } }), {
        status: 200,
        headers: { 'content-disposition': 'attachment; filename="harmoniq-account.json"' },
      })
    );
    const request = new NextRequest('http://localhost:3000/api/account-export', {
      headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' },
    });
    const res = await exportData(request);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${REGISTRY}/api/me/export`);
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer access-token',
      'X-Forwarded-For': '203.0.113.7',
    });
  });

  it('refuses the export without a session', async () => {
    jar.clear();
    const res = await exportData(new NextRequest('http://localhost:3000/api/account-export'));
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('deletes the account, then clears this browser’s session', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const form = new FormData();
    form.set('confirm', ' a@example.com ');
    await expect(deleteAccountAction({ status: 'idle' }, form)).rejects.toThrow(
      'NEXT_REDIRECT /auth/login'
    );
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${REGISTRY}/api/me`);
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(init.body)).toEqual({ confirm: 'a@example.com' });
    const cleared = setCookie.mock.calls.filter(([, value]) => value === '').map(([n]) => n);
    expect(cleared.sort()).toEqual(['hq_refresh', 'hq_session']);
  });

  it('asks for a fresh sign-in when the registry wants one', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: 'REAUTH_REQUIRED', message: 'Confirm it is you' } }),
        { status: 403 }
      )
    );
    const form = new FormData();
    form.set('confirm', 'a@example.com');
    expect(await deleteAccountAction({ status: 'idle' }, form)).toEqual({
      status: 'error',
      message: 'accountDeleteReauth',
    });
    expect(redirect).not.toHaveBeenCalled();
    expect(setCookie).not.toHaveBeenCalled();
  });
});
