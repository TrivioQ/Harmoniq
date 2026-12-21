// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { handleWebhookDelivery, WebhookJobData, WebhookBoss } from '../../jobs/webhooks';
import { verifySignature } from '../../services/signing';
import { ConsoleLogger } from '../../adapters/ConsoleLogger';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';

const server = setupServer();

describe('Webhook Jobs', () => {
  const logger = new ConsoleLogger();

  beforeAll(() => {
    server.listen();
  });

  afterAll(() => {
    server.close();
  });

  it('handleWebhookDelivery should succeed and log delivery on 200 OK', async () => {
    let receivedSignature: string | null = null;
    server.use(
      http.post('https://example.com/webhook', ({ request }) => {
        receivedSignature = request.headers.get('X-Harmoniq-Signature');
        return HttpResponse.json({ success: true }, { status: 200 });
      })
    );

    const db = {
      webhookEndpoint: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'endpoint-1',
          url: 'https://example.com/webhook',
          secret: 'test-secret',
          active: true,
          paused: false,
          maxRetries: 3,
          backoffCeilingMs: 300000,
        }),
      },
      webhookDelivery: {
        create: vi.fn().mockResolvedValue({}),
      },
      webhookDeadLetter: {
        create: vi.fn(),
      },
    };

    const job = {
      data: {
        workspaceId: 'ws-1',
        webhookEndpointId: 'endpoint-1',
        event: 'module.deployed',
        payload: { module: 'test', version: '1.0.0' },
        attempt: 0,
        firstAttemptAt: new Date().toISOString(),
      } as WebhookJobData,
    };

    const boss = { send: vi.fn() } as unknown as WebhookBoss;

    await handleWebhookDelivery(job, db, logger, boss);

    expect(receivedSignature).toBeTruthy();
    expect(db.webhookDelivery.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          success: true,
        }),
      })
    );
    expect(boss.send).not.toHaveBeenCalled();
    expect(db.webhookDeadLetter.create).not.toHaveBeenCalled();
  });

  it('signs with a timestamp and keeps one delivery id across retries (L-2)', async () => {
    const received: Array<{ headers: Headers; body: string }> = [];
    server.use(
      http.post('https://example.com/webhook-l2', async ({ request }) => {
        received.push({ headers: request.headers, body: await request.text() });
        return HttpResponse.json({ error: 'busy' }, { status: 503 });
      })
    );
    const db = {
      webhookEndpoint: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'endpoint-l2',
          url: 'https://example.com/webhook-l2',
          secret: 'test-secret',
          active: true,
          paused: false,
          maxRetries: 3,
          backoffCeilingMs: 300000,
        }),
      },
      webhookDelivery: { create: vi.fn().mockResolvedValue({}) },
      webhookDeadLetter: { create: vi.fn() },
    };
    const boss = { send: vi.fn() } as unknown as WebhookBoss;
    const data: WebhookJobData = {
      workspaceId: 'ws-l2',
      webhookEndpointId: 'endpoint-l2',
      event: 'deploy.success',
      payload: { module: 'checkout' },
      attempt: 0,
      firstAttemptAt: new Date().toISOString(),
      deliveryId: 'delivery-123',
    };
    await handleWebhookDelivery({ data }, db, logger, boss);

    const [first] = received;
    expect(first.headers.get('X-Harmoniq-Delivery')).toBe('delivery-123');
    expect(
      verifySignature('test-secret', first.body, first.headers.get('X-Harmoniq-Signature-256'))
    ).toBe(true);
    expect(first.headers.get('X-Harmoniq-Signature')).toBeTruthy(); // legacy, still sent
    // The retry carries the same delivery id.
    const retry = (boss.send as ReturnType<typeof vi.fn>).mock.calls[0][1] as WebhookJobData;
    expect(retry).toMatchObject({ attempt: 1, deliveryId: 'delivery-123' });

    // A job queued before delivery ids existed gets a stable one.
    received.length = 0;
    const legacy = { ...data, deliveryId: undefined };
    await handleWebhookDelivery({ data: legacy }, db, logger, boss);
    await handleWebhookDelivery({ data: legacy }, db, logger, boss);
    const [a, b] = received.map((r) => r.headers.get('X-Harmoniq-Delivery'));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(b).toBe(a);
  });

  it('handleWebhookDelivery should retry on 500 error', async () => {
    server.use(
      http.post('https://example.com/webhook-fail', () => {
        return HttpResponse.json({ error: 'fail' }, { status: 500 });
      })
    );

    const db = {
      webhookEndpoint: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'endpoint-2',
          url: 'https://example.com/webhook-fail',
          secret: 'test-secret',
          active: true,
          paused: false,
          maxRetries: 3,
          backoffCeilingMs: 300000,
        }),
      },
      webhookDelivery: {
        create: vi.fn().mockResolvedValue({}),
      },
      webhookDeadLetter: {
        create: vi.fn(),
      },
    };

    const job = {
      data: {
        workspaceId: 'ws-2',
        webhookEndpointId: 'endpoint-2',
        event: 'module.deployed',
        payload: { module: 'test', version: '1.0.0' },
        attempt: 0,
        firstAttemptAt: new Date().toISOString(),
      } as WebhookJobData,
    };

    const boss = { send: vi.fn() } as unknown as WebhookBoss;

    await handleWebhookDelivery(job, db, logger, boss);

    expect(db.webhookDelivery.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          success: false,
        }),
      })
    );
    expect(boss.send).toHaveBeenCalledWith(
      'webhook.deliver',
      expect.objectContaining({
        attempt: 1,
      }),
      expect.any(Object)
    );
    expect(db.webhookDeadLetter.create).not.toHaveBeenCalled();
  });

  it('handleWebhookDelivery should dead-letter on max retries exhausted', async () => {
    server.use(
      http.post('https://example.com/webhook-fail', () => {
        return HttpResponse.json({ error: 'fail' }, { status: 500 });
      })
    );

    const db = {
      webhookEndpoint: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'endpoint-3',
          url: 'https://example.com/webhook-fail',
          secret: 'test-secret',
          active: true,
          paused: false,
          maxRetries: 2,
          backoffCeilingMs: 300000,
        }),
      },
      webhookDelivery: {
        create: vi.fn().mockResolvedValue({}),
      },
      webhookDeadLetter: {
        create: vi.fn().mockResolvedValue({}),
      },
    };

    const job = {
      data: {
        workspaceId: 'ws-3',
        webhookEndpointId: 'endpoint-3',
        event: 'module.deployed',
        payload: { module: 'test', version: '1.0.0' },
        attempt: 2, // Reached max retries
        firstAttemptAt: new Date().toISOString(),
      } as WebhookJobData,
    };

    const boss = { send: vi.fn() } as unknown as WebhookBoss;

    await handleWebhookDelivery(job, db, logger, boss);

    expect(db.webhookDelivery.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          success: false,
        }),
      })
    );
    expect(db.webhookDeadLetter.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalAttempts: 2,
        }),
      })
    );
    expect(boss.send).not.toHaveBeenCalled();
  });
});
