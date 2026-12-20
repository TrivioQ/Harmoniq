// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { Prisma, PrismaClient } from '@prisma/client';

export * from '@prisma/client';

export type TenantTx = Prisma.TransactionClient;

export interface DbClients {
  /** Runtime tenant role (harmoniq_app). Subject to RLS: only usable via `withTenant`. */
  db: PrismaClient;
  /**
   * Schema owner (harmoniq). Bypasses RLS. Only for resolving the tenant before any
   * tenant-scoped work (workspace by slug, API key by id), background jobs, and
   * instance-admin operations.
   */
  systemDb: PrismaClient;
}

export function createDbClients(env: NodeJS.ProcessEnv = process.env): DbClients {
  const systemUrl = env.SYSTEM_DATABASE_URL;
  if (!systemUrl) {
    // Falling back to the tenant role would make every system query silently return nothing.
    throw new Error('SYSTEM_DATABASE_URL is required (schema owner connection, see .env.example)');
  }
  const url = env.DATABASE_URL;
  return {
    db: url
      ? new PrismaClient({ datasources: { db: { url: utcSessionUrl(url) } } })
      : new PrismaClient(),
    systemDb: new PrismaClient({ datasources: { db: { url: utcSessionUrl(systemUrl) } } }),
  };
}

/**
 * Columns are `timestamp without time zone`: Prisma writes and compares UTC, but
 * `@default(now())` is written in the session's time zone. On a server not set to UTC
 * (embedded Postgres on a laptop inherits the machine's zone), defaulted timestamps were
 * hours off and health/alert windows saw no samples. Every session runs in UTC instead,
 * unless the URL already sets a time zone.
 */
export function utcSessionUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url; // Not a URL Prisma would accept either; let Prisma report it.
  }
  const options = parsed.searchParams.get('options');
  if (options && /timezone\s*=/i.test(options)) return url;
  parsed.searchParams.set('options', options ? `${options} -c TimeZone=UTC` : '-c TimeZone=UTC');
  return parsed.toString();
}

/**
 * Runs `fn` in a transaction scoped to one workspace. Every query inside sees only that
 * workspace's rows (enforced by Postgres RLS, not by application filters).
 */
export function withTenant<T>(
  client: PrismaClient,
  workspaceId: string,
  fn: (tx: TenantTx) => Promise<T>,
  options?: { timeout?: number; maxWait?: number }
): Promise<T> {
  return client.$transaction(async (tx) => {
    // is_local = true: the setting ends with this transaction, so pooled connections
    // never leak one tenant's context into another request.
    await tx.$executeRaw`SELECT set_config('app.current_workspace_id', ${workspaceId}, true)`;
    return fn(tx);
  }, options);
}

/**
 * MT-07/08 (ADR-010): runs `fn` in a transaction scoped to one organization. Queries see
 * the organization's own rows (members, keys, audit, SCIM, domains) and the rows of its
 * workspaces, nothing of other organizations or standalone workspaces (enforced by RLS).
 * The workspace list is resolved inside the transaction, so it is consistent with it.
 * Deleted workspaces (TLC-02) are left out: their data is not part of the organization's
 * views while they wait for a restore or the purge.
 */
export function withOrg<T>(
  client: PrismaClient,
  organizationId: string,
  fn: (tx: TenantTx) => Promise<T>,
  options?: { timeout?: number; maxWait?: number }
): Promise<T> {
  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`;
    // The "Workspace" policy admits the organization's workspaces by `organizationId`.
    await tx.$executeRaw`SELECT set_config(
      'app.current_org_workspace_ids',
      coalesce((SELECT string_agg("id", ',') FROM "Workspace"
                  WHERE "organizationId" = ${organizationId} AND "deletedAt" IS NULL), ''),
      true)`;
    return fn(tx);
  }, options);
}
