// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { computeIntegrity } from '@harmoniq/core/dist/validation/bundle';
import { run } from '../index';

const REGISTRY = 'http://registry.test';
const KEY = 'hq_key1_secret';
const BUNDLE = 'export const mount = () => {};';
const BUNDLE_URL = 'https://cdn.test/header/1.0.0.js';

/** A workspace with two host apps; `header` is deployed to storefront only (or nowhere). */
let headerIn: string[] = ['storefront'];
const server = setupServer(
  http.get(`${REGISTRY}/health`, () => HttpResponse.json({ status: 'ok' })),
  http.get(`${REGISTRY}/api/workspaces/acme`, () =>
    HttpResponse.json({
      hostApps: ['storefront', 'admin'].map((slug, i) => ({
        slug,
        isDefault: i === 0,
        environments: [{ slug: 'production', published: null }],
      })),
    })
  ),
  http.get(`${REGISTRY}/api/manifest/acme/:host/production`, async ({ params }) =>
    HttpResponse.json({
      etag: `sha256-${params.host}`,
      modules: headerIn.includes(params.host as string)
        ? [
            {
              name: 'header',
              version: '1.0.0',
              url: BUNDLE_URL,
              integrity: await computeIntegrity(
                new TextEncoder().encode(BUNDLE).buffer as ArrayBuffer
              ),
            },
          ]
        : [],
    })
  ),
  http.get(
    BUNDLE_URL,
    () =>
      new HttpResponse(BUNDLE, {
        headers: { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' },
      })
  )
);

describe('harmoniq doctor across host apps', () => {
  let configDir: string;
  let stdout: string[];
  const doctor = (...extra: string[]) =>
    run([
      'node',
      'harmoniq',
      '--registry-url',
      REGISTRY,
      '--api-key',
      KEY,
      '--workspace',
      'acme',
      '--json',
      'doctor',
      '--module',
      'header',
      '--env',
      'production',
      ...extra,
    ]);
  const checks = () =>
    (JSON.parse(stdout.at(-1)!) as { ok: boolean; checks: Array<{ name: string; status: string }> })
      .checks;

  beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
  afterAll(() => server.close());
  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'harmoniq-doctor-'));
    process.env.HARMONIQ_CONFIG_DIR = configDir;
    stdout = [];
    headerIn = ['storefront'];
    vi.spyOn(console, 'log').mockImplementation((m) => void stdout.push(String(m)));
    process.exitCode = undefined;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    delete process.env.HARMONIQ_CONFIG_DIR;
    process.exitCode = undefined;
    await rm(configDir, { recursive: true, force: true });
  });

  it('checks every host app with the environment, not just the default', async () => {
    await doctor();
    const byName = Object.fromEntries(checks().map((c) => [c.name, c.status]));
    expect(byName['[storefront] module "header" in manifest']).toBe('ok');
    expect(byName['[storefront] integrity (SRI) matches']).toBe('ok');
    expect(byName['[admin] manifest resolves']).toBe('ok');
    // Deployed to only some host apps: normal, not a failure.
    expect(byName['[admin] module "header" in manifest']).toBe('skip');
    expect(process.exitCode).toBeUndefined();
  });

  it('fails when no host app has the module', async () => {
    headerIn = [];
    await doctor();
    expect(checks().at(-1)).toMatchObject({
      name: 'module "header" in any host app',
      status: 'fail',
    });
    expect(process.exitCode).not.toBe(0);
  });

  it('checks only the named host app with --host', async () => {
    headerIn = ['admin'];
    await doctor('--host', 'admin');
    const names = checks().map((c) => c.name);
    expect(names).toContain('module "header" in manifest');
    expect(names.some((n) => n.startsWith('['))).toBe(false);
  });
});
