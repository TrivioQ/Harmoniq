// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { HarmoniqClient, Manifest } from '../index';
import { RemoteErrorBoundary } from '../react';
import { HARMONIQ_CLIENT_KEY, useRenderErrorReporting } from '../vue';

const manifest: Manifest = {
  schemaVersion: 2,
  workspaceSlug: 'acme',
  hostApp: { slug: 'portal', name: 'Portal' },
  environment: 'production',
  variant: 'stable',
  cohortId: 'stable',
  generatedAt: '2026-12-19T00:00:00.000Z',
  etag: 'sha256-1',
  modules: [
    { name: 'header', url: 'https://cdn/header.js', integrity: 'sha384-a', version: '1.1.0' },
  ],
};

/** A client with the manifest loaded and health reports captured. */
async function reportingClient() {
  const posted: Array<{ events: Array<Record<string, unknown>> }> = [];
  const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posted.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 202 });
    }
    return new Response(JSON.stringify(manifest), { status: 200 });
  });
  const client = new HarmoniqClient({
    registryUrl: 'http://registry.test',
    workspaceSlug: 'acme',
    hostApp: 'portal',
    environment: 'production',
    fetch: fetchImpl as unknown as typeof fetch,
    persist: false,
    reportHealth: true,
  });
  await client.init();
  const events = () => {
    client.flushHealth();
    return posted.flatMap((p) => p.events);
  };
  return { client, events };
}

describe('render errors as health (G3)', () => {
  it('reportRenderError sends a failed sample with phase "mount"', async () => {
    const { client, events } = await reportingClient();
    client.reportRenderError('header', new TypeError('cannot read x of undefined'));
    client.reportModuleError('header', new Error('chunk failed'));
    expect(events()).toEqual([
      {
        module: 'header',
        version: '1.1.0',
        success: false,
        error: 'TypeError: cannot read x of undefined',
        phase: 'mount',
      },
      { module: 'header', version: '1.1.0', success: false, error: 'Error: chunk failed' },
    ]);
    client.destroy();
  });

  it('React RemoteErrorBoundary shows the fallback and reports the error', async () => {
    const { client, events } = await reportingClient();
    const boundary = new RemoteErrorBoundary({
      module: 'header',
      fallback: (e: Error) => React.createElement('p', null, `unavailable: ${e.message}`),
    });
    boundary.context = client;
    expect(boundary.render()).toBeNull(); // no children, no error

    const error = new Error('mount exploded');
    boundary.state = RemoteErrorBoundary.getDerivedStateFromError(error);
    boundary.componentDidCatch(error);
    const rendered = boundary.render() as React.ReactElement<{ children: string }>;
    expect(rendered.props.children).toBe('unavailable: mount exploded');
    expect(events()).toMatchObject([
      { module: 'header', success: false, phase: 'mount', error: 'Error: mount exploded' },
    ]);
    client.destroy();
  });

  it('React RemoteErrorBoundary works outside a provider (nothing to report to)', () => {
    const boundary = new RemoteErrorBoundary({ module: 'header', fallback: 'gone' });
    boundary.context = null;
    boundary.state = { error: new Error('x') };
    expect(() => boundary.componentDidCatch(new Error('x'))).not.toThrow();
    expect(boundary.render()).toBe('gone');
  });

  it('Vue useRenderErrorReporting reports errors from descendants', async () => {
    const { client, events } = await reportingClient();
    const Remote = defineComponent({
      render() {
        throw new Error('vue mount exploded');
      },
    });
    const Slot = defineComponent({
      setup() {
        useRenderErrorReporting('header');
        return () => h(Remote);
      },
    });
    const app = createSSRApp(Slot);
    app.provide(HARMONIQ_CLIENT_KEY, client);
    app.config.errorHandler = () => undefined;
    await renderToString(app).catch(() => undefined);
    expect(events()).toMatchObject([
      { module: 'header', success: false, phase: 'mount', error: 'Error: vue mount exploded' },
    ]);
    client.destroy();
  });
});
