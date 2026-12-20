// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { evaluateRule } from '../services/alerts';
import { Fixtures, bearer } from './helpers/fixtures';

/** Findings from the enterprise-shop evaluation: one active version, honest rollbacks. */
describe('Version integrity', () => {
  let app: FastifyInstance;
  let fx: Fixtures;
  let ws: string;
  let workspaceId: string;
  let token: string;
  let hostAppId: string;
  let productionId: string;

  const api = (method: 'GET' | 'POST', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: bearer(token) });
  const deploy = (module: string, version: string, extra: object = {}) =>
    api('POST', `/api/workspaces/${ws}/modules/${module}/deploy`, {
      environment: 'production',
      url: `https://cdn.example.com/${module}/${version}.js`,
      version,
      integrity: `sha384-${Buffer.from(`${module}@${version}`).toString('base64')}`,
      ...extra,
    });
  const rollback = (module: string, body: object = { previous: true }) =>
    api('POST', `/api/workspaces/${ws}/modules/${module}/rollback`, {
      environment: 'production',
      ...body,
    });
  const activeVersion = async (module: string) => (await activeRows(module))[0]?.version;
  const activeRows = (module: string) =>
    app.container.systemDb.moduleVersion.findMany({
      where: {
        workspaceId,
        remoteModule: { slug: module },
        environment: { slug: 'production' },
        status: 'active',
        deletedAt: null,
      },
    });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    fx = new Fixtures(app);
    const { workspace, hostApp } = await fx.workspace();
    ws = workspace.slug;
    workspaceId = workspace.id;
    hostAppId = hostApp.id;
    productionId = hostApp.Environments.find((e) => e.slug === 'production')!.id;
    // Many deploys in a minute: above the hobby plan's deploy rate limit.
    await app.container.systemDb.workspaceConfig.upsert({
      where: { workspaceId },
      create: { workspaceId, plan: 'enterprise' },
      update: { plan: 'enterprise' },
    });
    const owner = await fx.user();
    await fx.member(workspace.id, owner.id, 'owner');
    token = await fx.session(owner);
  });

  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });

  it('B1: parallel deploys leave exactly one active version (VER-03)', async () => {
    expect((await deploy('checkout', '0.0.0')).statusCode).toBe(201);
    for (let round = 1; round <= 4; round++) {
      const results = await Promise.all(
        [1, 2, 3, 4, 5].map((n) => deploy('checkout', `${round}.${n}.0`))
      );
      expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201]);
      expect(await activeRows('checkout')).toHaveLength(1);
    }
    const manifest = await app.inject({
      method: 'GET',
      url: `/api/manifest/${ws}/portal/production`,
    });
    const modules = (manifest.json() as { modules: Array<{ name: string }> }).modules;
    expect(modules.filter((m) => m.name === 'checkout')).toHaveLength(1);
  });

  it('B3: "previous" never returns to a version that was rolled back', async () => {
    await fx.module(workspaceId, hostAppId, 'recs');
    for (const v of ['1.0.0', '1.1.0', '1.2.0'])
      expect((await deploy('recs', v)).statusCode).toBe(201);
    // 1.2.0 is bad: back to 1.1.0, and 1.2.0 is marked.
    expect((await rollback('recs')).json()).toMatchObject({ version: '1.1.0' });
    // 1.3.0 fails too: "previous" skips 1.2.0 (deployed later than 1.1.0, but rolled back).
    expect((await deploy('recs', '1.3.0')).statusCode).toBe(201);
    expect((await rollback('recs')).json()).toMatchObject({ version: '1.1.0' });
  });

  it('B3: auto-rollback skips rolled-back versions too', async () => {
    const mod = await fx.module(workspaceId, hostAppId, 'recs-auto');
    for (const v of ['1.0.0', '1.1.0', '1.2.0']) await deploy('recs-auto', v);
    await rollback('recs-auto'); // 1.2.0 rolled back → 1.1.0
    await deploy('recs-auto', '1.3.0');
    const rule = await api('POST', `/api/workspaces/${ws}/alerts`, {
      name: 'Success rate',
      condition: 'load_success_rate',
      threshold: 0.95,
      action: 'auto_rollback',
      module: 'recs-auto',
      environment: 'production',
      minSamples: 10,
    });
    expect(rule.statusCode).toBe(201);
    await app.container.systemDb.moduleHealthEvent.createMany({
      data: Array.from({ length: 12 }, (_, i) => ({
        workspaceId,
        remoteModuleId: mod.id,
        environmentId: productionId,
        variant: 'stable',
        version: '1.3.0',
        success: i < 6,
      })),
    });
    const { systemDb, withTenant, mutations, webhooks, logger } = app.container;
    const stored = await systemDb.alertRule.findUniqueOrThrow({
      where: { id: rule.json().id },
      include: {
        workspace: { select: { id: true, slug: true } },
        remoteModule: { include: { hostApp: true } },
        environment: true,
      },
    });
    await evaluateRule({ systemDb, withTenant, mutations, webhooks, logger }, stored);
    expect(await activeVersion('recs-auto')).toBe('1.1.0');
  });

  it('B3: naming a rolled-back version explicitly works, with a warning', async () => {
    await fx.module(workspaceId, hostAppId, 'recs-pin');
    for (const v of ['1.0.0', '1.1.0']) await deploy('recs-pin', v);
    await rollback('recs-pin');
    const res = await rollback('recs-pin', { version: '1.1.0' });
    expect(res.statusCode).toBe(200);
    expect(res.json().warnings[0]).toMatch(/1\.1\.0 was rolled back/);
  });

  it('B1: the database refuses a second active version (backstop)', async () => {
    const [row] = await activeRows('checkout');
    await expect(
      app.container.systemDb.moduleVersion.create({
        data: {
          workspaceId,
          remoteModuleId: row.remoteModuleId,
          environmentId: row.environmentId,
          version: 'dup',
          url: 'https://cdn.example.com/checkout/dup.js',
          integrity: row.integrity,
          status: 'active',
          deployedBy: 'test',
          deployedByType: 'user',
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('B5: a version label cannot be reused with another artifact unless forced', async () => {
    await fx.module(workspaceId, hostAppId, 'imm');
    expect((await deploy('imm', '1.0.0')).statusCode).toBe(201);
    const other = { url: 'https://cdn.example.com/imm/other.js', integrity: 'sha384-b3RoZXI=' };
    const refused = await deploy('imm', '1.0.0', other);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details.url).toBe('https://cdn.example.com/imm/1.0.0.js');
    const dry = await deploy('imm', '1.0.0', { ...other, dryRun: true });
    expect(dry.json().validation.versionConflict).toBeDefined();
    const forced = await deploy('imm', '1.0.0', { ...other, force: true });
    expect(forced.statusCode).toBe(201);
    const audit = await app.container.systemDb.auditEvent.findFirstOrThrow({
      where: { workspaceId, resourceId: forced.json().id },
    });
    expect(audit.action).toBe('module.deploy_forced');
    expect(audit.metadata).toMatchObject({ versionReused: { url: expect.any(String) } });
  });

  it('B5: retrying the deploy of the active artifact changes nothing', async () => {
    await fx.module(workspaceId, hostAppId, 'retry');
    const first = await deploy('retry', '2.0.0');
    expect(first.statusCode).toBe(201);
    const again = await deploy('retry', '2.0.0');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ id: first.json().id, unchanged: true });
    // Redeploying an older artifact under its own label is still a normal deploy.
    await deploy('retry', '2.1.0');
    expect((await deploy('retry', '2.0.0')).statusCode).toBe(201);
    expect(await activeVersion('retry')).toBe('2.0.0');
  });

  it('B6: a slug in two host apps is addressed with the host app', async () => {
    const admin = await app.container.systemDb.hostApp.create({
      data: {
        workspaceId,
        name: 'Admin',
        slug: 'admin',
        Environments: { create: [{ name: 'Production', slug: 'production' }] },
      },
    });
    await fx.module(workspaceId, admin.id, 'checkout');
    const body = {
      environment: 'production',
      url: 'https://cdn.example.com/admin-checkout/1.0.0.js',
      version: 'admin-1.0.0',
      integrity: 'sha384-YWRtaW4=',
    };
    const base = `/api/workspaces/${ws}/modules`;
    const ambiguous = await api('POST', `${base}/checkout/deploy`, body);
    expect(ambiguous.statusCode).toBe(409);
    expect(ambiguous.json().error.details.candidates).toHaveLength(2);

    const byQuery = await api('POST', `${base}/checkout/deploy?hostApp=admin`, body);
    expect(byQuery.statusCode).toBe(201);
    expect(byQuery.json().environmentId).not.toBe(productionId);

    const byRef = await api('POST', `${base}/${encodeURIComponent('portal/checkout')}/rollback`, {
      environment: 'production',
      previous: true,
    });
    expect(byRef.statusCode).toBe(200);

    const kill = await app.inject({
      method: 'PUT',
      url: `${base}/checkout/kill-switch?hostApp=admin`,
      payload: { environment: 'production', disabled: true, reason: 'admin checkout broken' },
      headers: bearer(token),
    });
    expect(kill.statusCode).toBe(200);
    const wrongHost = await api('POST', `${base}/admin%2Fcheckout/deploy?hostApp=portal`, body);
    expect(wrongHost.statusCode).toBe(404);
  });
});
