// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { Fixtures, bearer } from './helpers/fixtures';

/**
 * L-1 (security audit 2026-12): the default write limit counts per verified caller, or per
 * address, never per whatever Authorization header a client makes up.
 */
describe('Default write rate limit (L-1)', () => {
  let app: FastifyInstance;
  let fx: Fixtures;
  let max = 0;
  const saved = process.env.HARMONIQ_WRITE_RATE_LIMIT;

  beforeAll(async () => {
    process.env.HARMONIQ_WRITE_RATE_LIMIT = '5';
    app = await buildApp();
    // Writes without a limit of their own get the default (added by the onRoute hook).
    app.post('/test/l1/open', async () => ({ ok: true }));
    app.post('/test/l1/signed-in', { preHandler: app.authenticate }, async () => ({ ok: true }));
    await app.ready();
    fx = new Fixtures(app);
    max = app.container.settings.rateLimits().write;
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.HARMONIQ_WRITE_RATE_LIMIT;
    else process.env.HARMONIQ_WRITE_RATE_LIMIT = saved;
    await fx.cleanup();
    await app.close();
  });

  it('limits a client per address however it changes its Authorization header', async () => {
    const send = () =>
      app.inject({
        method: 'POST',
        url: '/test/l1/open',
        remoteAddress: '198.51.100.77',
        headers: bearer(`made-up-${randomUUID()}`),
      });
    for (let i = 0; i < max; i++) expect((await send()).statusCode).toBe(200);
    const limited = await send();
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');
  });

  it('gives each signed-in caller their own budget, wherever they come from', async () => {
    const [a, b] = await Promise.all([fx.user(), fx.user()]);
    const [ta, tb] = await Promise.all([fx.session(a), fx.session(b)]);
    const send = (token: string, n: number) =>
      app.inject({
        method: 'POST',
        url: '/test/l1/signed-in',
        remoteAddress: `203.0.113.${n}`,
        headers: bearer(token),
      });
    for (let i = 0; i < max; i++) expect((await send(ta, i + 1)).statusCode).toBe(200);
    expect((await send(ta, 99)).statusCode).toBe(429);
    expect((await send(tb, 99)).statusCode).toBe(200);
    // A bad token doesn't spend a real user's budget.
    expect((await send('not-a-token', 99)).statusCode).toBe(401);
  });

  it('limits writes with bad credentials per address, before checking them', async () => {
    const send = () =>
      app.inject({
        method: 'POST',
        url: '/test/l1/signed-in',
        remoteAddress: '198.51.100.88',
        headers: bearer(`hq_${randomUUID().replace(/-/g, '')}_guess`),
      });
    for (let i = 0; i < max; i++) expect((await send()).statusCode).toBe(401);
    const limited = await send();
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    // Another address is unaffected.
    const other = await app.inject({
      method: 'POST',
      url: '/test/l1/signed-in',
      remoteAddress: '198.51.100.89',
      headers: bearer('still-wrong'),
    });
    expect(other.statusCode).toBe(401);
  });
});
