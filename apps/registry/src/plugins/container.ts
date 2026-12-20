// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { Domains } from '../services/domains';
import fp from 'fastify-plugin';
import { FastifyPluginAsync } from 'fastify';
import { ICache } from '@harmoniq/core/dist/ports/ICache';
import { ILogger } from '@harmoniq/core/dist/ports/ILogger';
import { PinoLogger } from '../adapters/PinoLogger';
import { RedisCache } from '../adapters/RedisCache';
import { InMemoryLRUCache } from '../adapters/InMemoryLRUCache';
import { PrismaClient } from '@prisma/client';
import { createDbClients, withOrg, withTenant, TenantTx } from '@harmoniq/db';
import { PgBoss } from 'pg-boss';
import { WebhookDispatcher, createWebhookDispatcher } from '../services/webhookDispatcher';
import { OrgSharedModules } from '../services/orgShared';
import { ManifestMutations, MutationTarget } from '../services/manifestMutation';
import { ManifestPublisher } from '../services/manifestPublisher';
import { StorageTarget, guardWorkspaceEndpoints } from '../adapters/storage/createStorage';
import { IMailer } from '@harmoniq/core/dist/ports/IMailer';
import { ConsoleMailer } from '../adapters/mail/ConsoleMailer';
import { InstanceSettings } from '../services/instanceSettings';
import { withSpan } from '../services/tracing';
import { Plans } from '../services/plans';
import { Quotas } from '../services/quotas';
import { UsageMeter } from '../services/usage';
import { OrgEvents } from '../services/orgEvents';
import {
  checkPublicUrl,
  createSafeFetch,
  parseOutboundAllowList,
  setOutboundAllowList,
} from '../services/outbound';

export interface AppContainer {
  cache: ICache;
  logger: ILogger;
  /** Tenant role, subject to RLS. Use through `withTenant`; bare queries return no rows. */
  db: PrismaClient;
  /** Schema owner, bypasses RLS. Tenant resolution, jobs and instance admin only. */
  systemDb: PrismaClient;
  withTenant: <T>(
    workspaceId: string,
    fn: (tx: TenantTx) => Promise<T>,
    options?: { timeout?: number }
  ) => Promise<T>;
  /**
   * MT-07/08: a transaction scoped to an organization: its own rows and its workspaces'
   * (RLS). For organization routes and cross-workspace reads within one organization.
   */
  withOrg: <T>(
    organizationId: string,
    fn: (tx: TenantTx) => Promise<T>,
    options?: { timeout?: number }
  ) => Promise<T>;
  boss: PgBoss | null;
  webhooks: WebhookDispatcher;
  /** The single path for manifest-changing operations. */
  mutations: ManifestMutations;
  /**
   * Outbound email (INST-12, live): null when none is configured in production (email
   * sign-in is then disabled).
   */
  readonly mailer: IMailer | null;
  /** Instance default storage (INST-11, live); null when there is none. */
  readonly instanceStorage: StorageTarget | null;
  /** INST-11..17: instance settings from the database over the environment. */
  settings: InstanceSettings;
  /** PLN-01..03, RL-04: plans and what they allow. */
  plans: Plans;
  publisher: ManifestPublisher;
  /** ORG-10/11: modules shared across an organization's workspaces. */
  orgShared: OrgSharedModules;
  /** DOM-01..05: domains proven by DNS. */
  domains: Domains;
  /** PLN-04/05: usage against plan quotas. */
  quotas: Quotas;
  /** USG-01: request counters, flushed to `UsageDaily` every minute. */
  usage: UsageMeter;
  /** TAD-09/10: organization events to org webhooks and notification channels. */
  orgEvents: OrgEvents;
}

declare module 'fastify' {
  interface FastifyInstance {
    container: AppContainer;
  }
}

/** B2: how long a request waits for its inline manifest publish before leaving it to the queue. */
const INLINE_PUBLISH_MS = 3000;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

const containerPlugin: FastifyPluginAsync = async (fastify, _options) => {
  const logger = new PinoLogger({ service: 'registry' });
  // Matches the save-time check in routes/workspaces.ts: production endpoints are public.
  guardWorkspaceEndpoints(fastify.config.isProduction);
  // G1: internal CDNs, buckets and webhook receivers the operator allows (or none).
  setOutboundAllowList(parseOutboundAllowList(fastify.config.outboundAllow));
  if (fastify.config.outboundAllow.length) {
    logger.info(`Outbound requests may reach: ${fastify.config.outboundAllow.join(', ')}`);
  }

  // Resolve Cache
  let cache: ICache;
  if (fastify.config.cacheAdapter === 'redis' && fastify.config.redisUrl) {
    cache = new RedisCache(fastify.config.redisUrl);
    logger.info('Using RedisCache adapter');
  } else {
    cache = new InMemoryLRUCache();
    logger.info('Using InMemoryLRUCache adapter');
    if (fastify.config.isProduction) {
      // Invalidations stay inside this process: other replicas keep serving old manifests
      // until their cache entries expire.
      logger.warn(
        'In-memory cache is only correct with a single registry replica. Set CACHE_ADAPTER=redis and REDIS_URL when running more than one.'
      );
    }
  }

  // Database
  const { db, systemDb } = createDbClients();

  // PgBoss
  let boss: PgBoss | null = null;
  // pg-boss manages its own schema, so it needs the owner role rather than the tenant role.
  if (process.env.SYSTEM_DATABASE_URL && process.env.NODE_ENV !== 'test') {
    boss = new PgBoss(process.env.SYSTEM_DATABASE_URL);
    boss.on('error', (err: unknown) => logger.error('pg-boss error', err as Error));
    // One span per job run (GC, webhooks, alerts, rollouts, scheduled operations …).
    const work = boss.work.bind(boss) as (...args: unknown[]) => Promise<string>;
    boss.work = ((name: string, ...rest: unknown[]) => {
      const handler = rest.pop() as (jobs: unknown) => Promise<unknown>;
      return work(name, ...rest, (jobs: unknown) =>
        withSpan(`harmoniq.job ${name}`, { 'harmoniq.job': name }, () => handler(jobs))
      );
    }) as typeof boss.work;
    await boss.start();
    logger.info('pg-boss started');
  }

  const tenant: AppContainer['withTenant'] = (workspaceId, fn, options) =>
    withTenant(db, workspaceId, fn, options);
  const org: AppContainer['withOrg'] = (organizationId, fn, options) =>
    withOrg(db, organizationId, fn, options);
  const webhooks = createWebhookDispatcher({ boss, logger, withTenant: tenant });

  const settings = new InstanceSettings({
    systemDb,
    config: fastify.config,
    logger,
    fallbackMailer: fastify.config.isProduction ? null : new ConsoleMailer(logger),
  });
  await settings.start();
  const { authMethods } = fastify.config;
  logger.info(
    `Sign-in methods allowed${authMethods.fromEnvironment ? ' by HARMONIQ_AUTH_METHODS' : ''}: ${authMethods.allowed.join(', ')}`
  );
  for (const warning of settings.authWarnings()) logger.warn(warning);

  // eslint-disable-next-line prefer-const -- used by the publisher before it is created
  let orgShared: OrgSharedModules;
  const shared = (workspaceId: string, environmentSlug: string) =>
    orgShared.forTarget(workspaceId, environmentSlug);
  const publisher = new ManifestPublisher({
    systemDb,
    withTenant: tenant,
    instance: () => settings.storage(),
    encryptionKey: fastify.config.encryptionKey,
    webhooks,
    logger,
    shared,
  });

  // Publish after every manifest change: queued (retried) when the job queue runs, inline
  // otherwise (tests, queue unavailable). `singletonKey` keeps at most one *queued* publish
  // per environment — it reads the latest state when it runs, so bursts collapse — while
  // a change made during a running publish still queues a new one. (No singletonSeconds:
  // that would drop the second publish of a burst and leave the CDN copy stale.)
  //
  // B2: with `inline`, the change is also published within the request (bounded by
  // INLINE_PUBLISH_MS), so a rollback or kill switch reaches the CDN copy at once instead of
  // after the queue. The queued publish still follows: it retries a failed or slow inline
  // publish and, reading the latest state, corrects an out-of-order write from another replica.
  const enqueuePublish = async (environmentId: string, opts: { inline?: boolean } = {}) => {
    const environment = { id: environmentId };
    if (boss) {
      if (opts.inline) {
        const inline = publisher.publishSerialized(environment.id).catch(() => undefined); // recorded on the environment
        await Promise.race([inline, delay(INLINE_PUBLISH_MS)]);
      }
      await boss.send(
        'manifest.publish',
        { environmentId: environment.id },
        { singletonKey: environment.id, retryLimit: 5, retryBackoff: true }
      );
    } else {
      await publisher.publishSerialized(environment.id).catch(() => undefined);
    }
  };
  orgShared = new OrgSharedModules({
    systemDb,
    withOrg: org,
    cache,
    logger,
    republish: enqueuePublish,
  });
  // Siblings in the organization see this workspace's shared modules (ORG-11).
  const onCommitted = async (target: MutationTarget) => {
    await enqueuePublish(target.environment.id, { inline: true });
    await orgShared.fanOut(target.workspace.id, target.environment.slug);
  };

  const plans = new Plans({
    systemDb,
    config: fastify.config,
    live: () => ({
      plans: { ...fastify.config.plans, ...settings.plans() },
      manifestRateLimits: settings.rateLimits().manifest,
    }),
  });
  // A plan setting changed (here or on another replica): entitlements are recomputed.
  settings.onChange(() => plans.forget());
  const usage = new UsageMeter({ systemDb, logger });
  const orgEvents = new OrgEvents({
    systemDb,
    boss,
    logger,
    encryptionKey: fastify.config.encryptionKey,
    mailer: () => settings.mailer(),
    instanceName: () => settings.branding().name,
    webOrigin: fastify.config.webOrigin,
    fetchImpl: createSafeFetch({ allowHttp: !fastify.config.isProduction }),
    checkUrl: (url) => checkPublicUrl(url, { allowHttp: !fastify.config.isProduction }),
  });

  usage.start();

  fastify.decorate('container', {
    cache,
    logger,
    db,
    systemDb,
    withTenant: tenant,
    withOrg: org,
    boss,
    webhooks,
    mutations: new ManifestMutations({
      withTenant: tenant,
      cache,
      webhooks,
      logger,
      onCommitted,
      shared,
    }),
    publisher,
    orgShared,
    settings,
    plans,
    quotas: new Quotas({ systemDb, plans, webhooks, logger, orgEvents }),
    usage,
    orgEvents,
    domains: new Domains({ systemDb, config: fastify.config }),
    get instanceStorage() {
      return settings.storage();
    },
    get mailer() {
      return settings.mailer();
    },
  });

  fastify.addHook('onClose', async (instance) => {
    instance.container.settings.stop();
    await instance.container.usage.stop().catch(() => undefined);
    if (instance.container.boss) {
      await instance.container.boss.stop();
    }
    await Promise.all([
      instance.container.db.$disconnect(),
      instance.container.systemDb.$disconnect(),
      instance.container.cache.close?.(),
    ]);
  });
};

export default fp(containerPlugin, {
  name: 'app-container',
});
