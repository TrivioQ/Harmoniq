// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, afterEach } from 'vitest';
import { IntegrityError, explainImportFailure } from '../index';

const ctx = (preload: Promise<boolean> | null) => ({
  name: 'header',
  version: '1.1.0',
  url: 'https://cdn.example.com/header/1.1.0.js',
  preload,
});
const generic = new TypeError('Failed to fetch dynamically imported module');

describe('explainImportFailure', () => {
  it('names an integrity mismatch when the preload failed but the bundle is reachable', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('export default 1')
    ) as unknown as typeof fetch;
    const error = await explainImportFailure(generic, ctx(Promise.resolve(false)), fetchImpl);
    expect(error).toBeInstanceOf(IntegrityError);
    expect((error as IntegrityError).message).toMatch(/^Integrity mismatch for header@1\.1\.0/);
    expect((error as IntegrityError).cause).toBe(generic);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://cdn.example.com/header/1.1.0.js',
      expect.objectContaining({ credentials: 'omit' })
    );
  });

  it('keeps the original error for a network failure', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    expect(await explainImportFailure(generic, ctx(Promise.resolve(false)), down)).toBe(generic);
    const notFound = vi.fn(
      async () => new Response('', { status: 404 })
    ) as unknown as typeof fetch;
    expect(await explainImportFailure(generic, ctx(Promise.resolve(false)), notFound)).toBe(
      generic
    );
  });

  it('keeps the original error when the preload loaded, or there was none', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await explainImportFailure(generic, ctx(Promise.resolve(true)), fetchImpl)).toBe(
      generic
    );
    expect(await explainImportFailure(generic, ctx(null), fetchImpl)).toBe(generic);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('loadModule with a tampered bundle (browser)', () => {
  const g = globalThis as Record<string, unknown>;
  afterEach(() => {
    delete g.document;
    vi.unstubAllGlobals();
  });

  it('rejects with IntegrityError and reports it to health', async () => {
    // A minimal DOM: the preload <link> fires `error`, as browsers do on a hash mismatch.
    g.document = {
      querySelectorAll: () => [],
      createElement: () => {
        const listeners: Record<string, () => void> = {};
        return {
          addEventListener: (type: string, fn: () => void) => (listeners[type] = fn),
          fire: (type: string) => listeners[type]?.(),
        };
      },
      head: { appendChild: (link: { fire: (t: string) => void }) => link.fire('error') },
    };
    const posted: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posted.push(String(init.body));
          return new Response(null, { status: 202 });
        }
        if (url.includes('/api/manifest/')) {
          return Response.json({
            schemaVersion: 2,
            workspaceSlug: 'acme',
            hostApp: { slug: 'portal', name: 'Portal' },
            environment: 'production',
            variant: 'stable',
            generatedAt: new Date().toISOString(),
            etag: 'e1',
            modules: [
              {
                name: 'header',
                // Unloadable in Node, like the browser's refused import.
                url: 'https://cdn.example.com/header/1.1.0.js',
                integrity: 'sha384-x',
                version: '1.1.0',
              },
            ],
          });
        }
        return new Response('export default 1'); // the bundle itself is reachable
      })
    );
    const { HarmoniqClient } = await import('../index');
    const client = new HarmoniqClient({
      registryUrl: 'https://registry.example.com',
      workspaceSlug: 'acme',
      hostApp: 'portal',
      persist: false,
      environment: 'production',
      reportHealth: { flushIntervalMs: 1 },
    });
    await client.init();
    await expect(client.loadModule('header')).rejects.toBeInstanceOf(IntegrityError);
    await vi.waitFor(() => expect(posted.join()).toContain('Integrity mismatch for header@1.1.0'));
    client.destroy();
  });
});
