// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { Fixtures, bearer } from './helpers/fixtures';

/** Workspaces start empty unless the caller asks for the `default` host app. */
describe('Default host app on workspace creation', () => {
  let app: FastifyInstance;
  let fx: Fixtures;
  let token: string;
  const created: string[] = [];

  const create = async (body: object) => {
    const slug = `wsd-${randomUUID().slice(0, 8)}`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/workspaces',
      headers: bearer(token),
      payload: { name: 'Defaults', slug, ...body },
    });
    expect(res.statusCode).toBe(201);
    created.push(slug);
    return slug;
  };
  const hostApps = async (slug: string) =>
    (
      await app.inject({ method: 'GET', url: `/api/workspaces/${slug}`, headers: bearer(token) })
    ).json().hostApps as Array<{ slug: string; isDefault: boolean }>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    fx = new Fixtures(app);
    token = await fx.session(await fx.user());
  });

  afterAll(async () => {
    await app.container.systemDb.workspace.deleteMany({ where: { slug: { in: created } } });
    await fx.cleanup();
    await app.close();
  });

  it('starts empty by default; the first host app created becomes the default', async () => {
    const slug = await create({});
    expect(await hostApps(slug)).toEqual([]);
    const res = await app.inject({
      method: 'POST',
      url: `/api/workspaces/${slug}/host-apps`,
      headers: bearer(token),
      payload: { name: 'Storefront', slug: 'storefront' },
    });
    expect(res.statusCode).toBe(201);
    expect(await hostApps(slug)).toMatchObject([{ slug: 'storefront', isDefault: true }]);
  });

  it('creates the default host app with defaultHostApp: true', async () => {
    const slug = await create({ defaultHostApp: true });
    expect(await hostApps(slug)).toMatchObject([{ slug: 'default', isDefault: true }]);
  });
});
