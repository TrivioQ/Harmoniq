// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { Prisma } from '@prisma/client';
import type { Environment, HostApp, ModuleVersion, RemoteModule } from '@prisma/client';
import type { TenantTx } from '@harmoniq/db';
import { ConflictError, NotFoundError } from '@harmoniq/core/dist/errors/AppError';

export type ModuleWithHost = RemoteModule & { hostApp: HostApp & { Environments: Environment[] } };

/**
 * Modules are addressed by id, by slug, or by `hostApp/slug`. Slugs are unique per host
 * app, so a slug that exists in several host apps of the workspace is ambiguous: name the
 * host app (in the ref, or as `hostApp`, e.g. a `?hostApp=` query parameter) or use the id.
 */
export async function resolveModule(
  tx: TenantTx,
  ref: string,
  hostApp?: string
): Promise<ModuleWithHost> {
  const include = { hostApp: { include: { Environments: true } } };
  const byId = await tx.remoteModule.findUnique({ where: { id: ref }, include });
  if (byId) {
    if (hostApp && byId.hostApp.slug !== hostApp) {
      throw new NotFoundError(`Module "${ref}" not found in host app "${hostApp}"`);
    }
    return byId;
  }

  const slash = ref.indexOf('/');
  const [host, slug] = slash > 0 ? [ref.slice(0, slash), ref.slice(slash + 1)] : [hostApp, ref];
  if (slash > 0 && hostApp && hostApp !== host) {
    throw new NotFoundError(`Module "${ref}" not found in host app "${hostApp}"`);
  }
  const bySlug = await tx.remoteModule.findMany({
    where: { slug, ...(host && { hostApp: { slug: host } }) },
    include,
    take: 2,
  });
  if (bySlug.length === 0) {
    throw new NotFoundError(`Module "${slug}" not found${host ? ` in host app "${host}"` : ''}`);
  }
  if (bySlug.length > 1) {
    throw new ConflictError(
      `Module slug "${slug}" exists in several host apps; name the host app (hostApp=…, or "<hostApp>/${slug}") or use the module id`,
      { candidates: bySlug.map((m) => ({ id: m.id, hostApp: m.hostApp.slug })) }
    );
  }
  return bySlug[0];
}

export function findEnvironment(module: ModuleWithHost, slug: string): Environment {
  const env = module.hostApp.Environments.find((e) => e.slug === slug);
  if (!env) {
    throw new NotFoundError(`Environment "${slug}" not found in host app "${module.hostApp.slug}"`);
  }
  return env;
}

export function versionDto(v: ModuleVersion, environmentSlug?: string) {
  return {
    id: v.id,
    moduleId: v.remoteModuleId,
    environmentId: v.environmentId,
    ...(environmentSlug && { environment: environmentSlug }),
    version: v.version,
    url: v.url,
    integrity: v.integrity,
    status: v.status,
    trafficPercent: v.trafficPercent,
    targeting: v.targeting ?? null,
    deployedBy: v.deployedBy,
    deployedByType: v.deployedByType,
    deployedAt: v.deployedAt.toISOString(),
    commitSha: v.commitSha,
    metadata: v.metadata,
    dependencies: v.dependencies,
    exposes: v.exposes,
    storagePath: v.storagePath,
    promotedFromId: v.promotedFromId,
    promotedFromEnv: v.promotedFromEnv,
    // STG-01: staged rollout progress while the version is a canary.
    rollout:
      v.rolloutSchedule && v.currentBandIndex !== null
        ? { ...(v.rolloutSchedule as object), currentBandIndex: v.currentBandIndex }
        : null,
  };
}

export type VersionDto = ReturnType<typeof versionDto>;

/** VER-03: exactly one non-canary active version per module + environment. */
export function deactivateActive(tx: TenantTx, moduleId: string, environmentId: string) {
  return tx.moduleVersion.updateMany({
    where: { remoteModuleId: moduleId, environmentId, status: 'active' },
    data: { status: 'inactive' },
  });
}

/**
 * VER-04: the version "roll back to the previous version" returns to, for manual
 * rollbacks and alert auto-rollbacks alike. The most recent version deployed before
 * `current` that was active once (never an aborted canary), was not itself taken out by
 * a rollback, and is not the same artifact as `current` (a redeploy of it would fail the
 * same way). Without `current`, the most recent such version.
 */
export function findPreviousGood(
  tx: TenantTx,
  moduleId: string,
  environmentId: string,
  current: Pick<ModuleVersion, 'deployedAt' | 'url' | 'integrity'> | null
) {
  return tx.moduleVersion.findFirst({
    where: {
      remoteModuleId: moduleId,
      environmentId,
      deletedAt: null,
      status: 'inactive',
      activatedAt: { not: null },
      rolledBackAt: null,
      ...(current && {
        deployedAt: { lt: current.deployedAt },
        NOT: { url: current.url, integrity: current.integrity },
      }),
    },
    orderBy: { deployedAt: 'desc' },
  });
}

/**
 * B5: a version label names one artifact per module + environment. Returns an existing
 * version with this label but another URL or integrity (a conflict), and the active
 * version when it is this exact artifact already (a retried deploy).
 */
export async function findVersionLabel(
  tx: TenantTx,
  moduleId: string,
  environmentId: string,
  artifact: { version: string; url: string; integrity: string }
) {
  const rows = await tx.moduleVersion.findMany({
    where: { remoteModuleId: moduleId, environmentId, version: artifact.version, deletedAt: null },
    orderBy: { deployedAt: 'desc' },
  });
  const same = (v: ModuleVersion) => v.url === artifact.url && v.integrity === artifact.integrity;
  return {
    conflict: rows.find((v) => !same(v)) ?? null,
    active: rows.find((v) => same(v) && v.status === 'active') ?? null,
  };
}

/** The 409 for a reused label (B5); `force` deploys it anyway, audited. */
export function versionLabelConflict(
  label: string,
  existing: Pick<ModuleVersion, 'id' | 'url' | 'integrity'>
) {
  return new ConflictError(
    `Version ${label} was already deployed here with a different artifact; use a new version label, or force`,
    { versionId: existing.id, url: existing.url, integrity: existing.integrity }
  );
}

/** Takes the active version out on a rollback, marking it so "previous" skips it (VER-04). */
export function deactivateForRollback(tx: TenantTx, moduleId: string, environmentId: string) {
  return tx.moduleVersion.updateMany({
    where: { remoteModuleId: moduleId, environmentId, status: 'active' },
    data: { status: 'inactive', rolledBackAt: new Date() },
  });
}

/** The running canary of a module in an environment, if any (one at most, CAN-01). */
export function findCanary(tx: TenantTx, moduleId: string, environmentId: string) {
  return tx.moduleVersion.findFirst({
    where: { remoteModuleId: moduleId, environmentId, status: 'canary', deletedAt: null },
  });
}

/**
 * Ends any running canary (back to inactive); returns the version it ended. `rolledBack`:
 * it was aborted (manually or by an alert), not replaced by a deploy.
 */
export async function endCanary(
  tx: TenantTx,
  moduleId: string,
  environmentId: string,
  opts: { rolledBack?: boolean } = {}
) {
  const canary = await findCanary(tx, moduleId, environmentId);
  if (canary) {
    await tx.moduleVersion.update({
      where: { id: canary.id },
      data: {
        status: 'inactive',
        ...(opts.rolledBack && { rolledBackAt: new Date() }),
        trafficPercent: null,
        rolloutSchedule: Prisma.DbNull,
        currentBandIndex: null,
        targeting: Prisma.DbNull,
      },
    });
  }
  return canary;
}
