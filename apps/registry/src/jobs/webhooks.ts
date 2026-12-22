// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { FastifyInstance } from 'fastify';
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { ILogger } from '@harmoniq/core/dist/ports/ILogger';
import { PgBoss } from 'pg-boss';
import { openSecret } from '../services/crypto';
import { checkPublicUrl, createSafeFetch } from '../services/outbound';
import { signatureHeaders } from '../services/signing';
import {
  NOTIFY_QUEUE,
  type NotifyJobData,
  ORG_WEBHOOK_QUEUE,
  handleOrgWebhookDelivery,
} from '../services/orgEvents';

export type WebhookJobData = {
  workspaceId: string;
  webhookEndpointId: string;
  event: string;
  payload: Record<string, unknown>;
  attempt: number;
  firstAttemptAt: string;
  /**
   * L-2: the delivery's id, the same on every retry (`X-Harmoniq-Delivery`), so receivers
   * can refuse repeats. Jobs queued before it existed get one derived from their fields.
   */
  deliveryId?: string;
};

/** The delivery id of a job: its own, or a stable one derived for older jobs. */
export const deliveryIdOf = (data: WebhookJobData) =>
  data.deliveryId ??
  crypto
    .createHash('sha256')
    .update(`${data.webhookEndpointId}|${data.event}|${data.firstAttemptAt}`)
    .digest('hex')
    .slice(0, 32);

export type WebhookDb = {
  webhookEndpoint: {
    findUnique: (args: { where: { id: string } }) => Promise<{
      id: string;
      active: boolean;
      paused: boolean;
      secret: string;
      url: string;
      maxRetries: number;
      backoffCeilingMs: number;
    } | null>;
  };
  webhookDelivery: {
    create: (args: { data: Prisma.WebhookDeliveryUncheckedCreateInput }) => Promise<unknown>;
  };
  webhookDeadLetter: {
    create: (args: { data: Prisma.WebhookDeadLetterUncheckedCreateInput }) => Promise<unknown>;
  };
};

export type WebhookBoss = Pick<PgBoss, 'send'>;

export interface WebhookDeliveryOptions {
  /** Decrypts secrets sealed with sealSecret (plaintext legacy secrets pass through). */
  encryptionKey?: Buffer;
  /** SSRF guard re-run on every attempt (DNS can change after the endpoint was created). */
  checkUrl?: (url: string) => Promise<string | null>;
  /**
   * Performs the POST. The registry passes a guarded fetch that re-checks every resolved
   * address at connect time, so the host can't re-resolve to an internal one after
   * `checkUrl` (DNS rebinding). Defaults to the global fetch.
   */
  fetchImpl?: typeof fetch;
}

export async function handleWebhookDelivery(
  job: { data: WebhookJobData },
  db: WebhookDb,
  logger: ILogger,
  boss: WebhookBoss,
  opts: WebhookDeliveryOptions = {}
) {
  const data = job.data;
  const endpoint = await db.webhookEndpoint.findUnique({
    where: { id: data.webhookEndpointId },
  });

  if (!endpoint || !endpoint.active || endpoint.paused) {
    logger.info(
      `Skipping webhook delivery for endpoint ${data.webhookEndpointId}: inactive or deleted`
    );
    return;
  }

  const payloadStr = JSON.stringify(data.payload);
  const secret = opts.encryptionKey
    ? openSecret(endpoint.secret, opts.encryptionKey)
    : endpoint.secret;
  const deliveryId = deliveryIdOf(data);

  const startTime = Date.now();
  let success = false;
  let statusCode: number | null = null;
  let responseBody: string | null = null;

  const blocked = opts.checkUrl ? await opts.checkUrl(endpoint.url) : null;
  try {
    if (blocked) throw new Error(`Blocked: ${blocked}`);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout

    const res = await (opts.fetchImpl ?? fetch)(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // L-2: signed with a timestamp and a delivery id, so a captured delivery can't be
        // replayed to the receiver (the legacy body-only signature is still sent).
        ...signatureHeaders(secret, payloadStr, { deliveryId }),
        'X-Harmoniq-Event': data.event,
      },
      body: payloadStr,
      signal: controller.signal,
      redirect: 'manual', // a redirect target was never checked by the SSRF guard
    });

    clearTimeout(timeoutId);

    statusCode = res.status;
    success = res.ok;

    if (!success) {
      responseBody = await res.text().catch(() => 'Could not read body');
    }
  } catch (e: unknown) {
    success = false;
    responseBody = e instanceof Error ? e.message : String(e);
  }

  const durationMs = Date.now() - startTime;

  // Log delivery attempt
  await db.webhookDelivery.create({
    data: {
      workspaceId: data.workspaceId,
      webhookEndpointId: endpoint.id,
      event: data.event,
      payload: data.payload as Prisma.InputJsonValue,
      attempt: data.attempt,
      statusCode,
      durationMs,
      success,
    },
  });

  if (success) {
    logger.info(`Webhook ${data.event} delivered to ${endpoint.url}`);
    return;
  }

  // Handle failure
  if (data.attempt >= endpoint.maxRetries) {
    // Exhausted -> Dead Letter
    await db.webhookDeadLetter.create({
      data: {
        workspaceId: data.workspaceId,
        webhookEndpointId: endpoint.id,
        event: data.event,
        payload: data.payload as Prisma.InputJsonValue,
        totalAttempts: data.attempt,
        firstAttemptAt: new Date(data.firstAttemptAt),
        exhaustedAt: new Date(),
        finalStatusCode: statusCode,
        finalResponseBody: responseBody?.substring(0, 1000),
      },
    });
    logger.warn(`Webhook ${data.event} to ${endpoint.url} exhausted and dead-lettered`);
    return; // Do not throw, we handled it
  }

  // Schedule next retry with exponential backoff
  const backoffDelay = Math.min(Math.pow(2, data.attempt) * 1000, endpoint.backoffCeilingMs);

  await boss.send(
    'webhook.deliver',
    {
      ...data,
      attempt: data.attempt + 1,
      deliveryId,
    },
    { startAfter: Math.floor(backoffDelay / 1000) }
  );

  logger.warn(`Webhook ${data.event} to ${endpoint.url} failed. Retrying in ${backoffDelay}ms`);
}

export async function registerWebhookJobs(fastify: FastifyInstance) {
  const boss = fastify.container.boss;
  const db = fastify.container.systemDb; // cross-tenant background work
  const logger = fastify.container.logger;

  if (!boss) return;

  // pg-boss 10+ requires queues to exist before schedule()/work(). Idempotent.
  await boss.createQueue('webhook.deliver');

  const allowHttp = !fastify.config.isProduction;
  const safeFetch = createSafeFetch({ allowHttp });
  // TAD-09/10: organization webhooks (same engine) and notification channels.
  await boss.createQueue(ORG_WEBHOOK_QUEUE);
  await boss.createQueue(NOTIFY_QUEUE);
  boss.work<WebhookJobData>(ORG_WEBHOOK_QUEUE, (jobs) =>
    Promise.all(
      (Array.isArray(jobs) ? jobs : [jobs]).map((job) =>
        handleOrgWebhookDelivery(job, db, logger, boss, {
          encryptionKey: fastify.config.encryptionKey,
          checkUrl: (url) => checkPublicUrl(url, { allowHttp }),
          fetchImpl: safeFetch,
        })
      )
    )
  );
  boss.work<NotifyJobData>(NOTIFY_QUEUE, (jobs) =>
    Promise.all(
      (Array.isArray(jobs) ? jobs : [jobs]).map((job) =>
        fastify.container.orgEvents.notify(job.data)
      )
    )
  );

  boss.work<WebhookJobData>('webhook.deliver', (jobs) => {
    const jobList = Array.isArray(jobs) ? jobs : [jobs];
    return Promise.all(
      jobList.map((job) =>
        handleWebhookDelivery(job, db, logger, boss, {
          encryptionKey: fastify.config.encryptionKey,
          checkUrl: (url) => checkPublicUrl(url, { allowHttp }),
          fetchImpl: safeFetch,
        })
      )
    );
  });
}
