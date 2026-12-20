// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { Fixtures, bearer } from './helpers/fixtures';

/** Smaller findings from the enterprise-shop evaluation: error codes, bodies, headers. */
describe('HTTP hygiene', () => {
  let app: FastifyInstance;
  let fx: Fixtures;
  let ws: string;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    fx = new Fixtures(app);
    const { workspace } = await fx.workspace();
    ws = workspace.slug;
    const owner = await fx.user();
    await fx.member(workspace.id, owner.id, 'owner');
    token = await fx.session(owner);
  });

  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });

  it('accepts a JSON content type with an empty body, as if there were no body', async () => {
    const freeze = `/api/workspaces/${ws}/host-apps/portal/environments/production/freeze`;
    const res = await app.inject({
      method: 'DELETE',
      url: freeze,
      headers: { ...bearer(token), 'content-type': 'application/json' },
      payload: '',
    });
    expect(res.statusCode).toBe(200);

    // A route that needs a body reports what is missing, not a content-type error.
    const rollback = await app.inject({
      method: 'POST',
      url: `/api/workspaces/${ws}/modules/checkout/rollback`,
      headers: { ...bearer(token), 'content-type': 'application/json' },
      payload: '',
    });
    expect(rollback.statusCode).toBe(400);
    expect(rollback.json().error.code).toBe('BAD_REQUEST');
    expect(rollback.json().error.message).toBe('Invalid request');
  });

  it('still refuses malformed JSON and prototype poisoning', async () => {
    const post = (payload: string) =>
      app.inject({
        method: 'POST',
        url: `/api/workspaces/${ws}/modules/checkout/rollback`,
        headers: { ...bearer(token), 'content-type': 'application/json' },
        payload,
      });
    expect((await post('{"environment":')).statusCode).toBe(400);
    expect((await post('{"__proto__":{"x":1},"environment":"production"}')).statusCode).toBe(400);
  });

  it('names client errors by status, not BAD_REQUEST for everything', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/no-such-route' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });

  it('lets other origins read public responses (CORP cross-origin), nothing else', async () => {
    const manifest = await app.inject({
      method: 'GET',
      url: `/api/manifest/${ws}/portal/production`,
    });
    expect(manifest.headers['cross-origin-resource-policy']).toBe('cross-origin');

    // Health beacons from host apps on any origin (HLT-01).
    const health = await app.inject({
      method: 'POST',
      url: `/api/health/${ws}/portal/production`,
      payload: { reports: [] },
    });
    expect(health.headers['cross-origin-resource-policy']).toBe('cross-origin');

    const me = await app.inject({ method: 'GET', url: '/api/me', headers: bearer(token) });
    expect(me.headers['cross-origin-resource-policy']).toBe('same-origin');
  });
});

describe('Rate-limit responses', () => {
  let app: FastifyInstance;
  const saved = process.env.HARMONIQ_WRITE_RATE_LIMIT;

  afterAll(async () => {
    await app?.close();
    if (saved === undefined) delete process.env.HARMONIQ_WRITE_RATE_LIMIT;
    else process.env.HARMONIQ_WRITE_RATE_LIMIT = saved;
  });

  it('say RATE_LIMITED, with Retry-After', async () => {
    process.env.HARMONIQ_WRITE_RATE_LIMIT = '1';
    app = await buildApp();
    await app.ready();
    const headers = { authorization: `Bearer hq_rl${Date.now()}_x` };
    const write = () =>
      app.inject({ method: 'POST', url: '/api/workspaces', headers, payload: {} });
    expect((await write()).statusCode).toBe(401);
    const limited = await write();
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.json().error.code).toBe('RATE_LIMITED');
  });
});
