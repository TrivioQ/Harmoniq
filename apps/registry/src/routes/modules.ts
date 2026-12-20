// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { Prisma } from '@prisma/client';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  StorageUnavailableError,
} from '@harmoniq/core/dist/errors/AppError';
import { DeployRequestSchema } from '@harmoniq/core/dist/schemas/DeployRequestSchema';
import {
  FREEZE_OVERRIDE_HEADER,
  PromoteRequestSchema,
  RollbackRequestSchema,
} from '@harmoniq/core/dist/schemas/RollbackRequestSchema';
import {
  CanaryActionRequestSchema,
  KillSwitchRequestSchema,
  SetCanaryRequestSchema,
} from '@harmoniq/core/dist/schemas/CanaryRequestSchema';
import {
  CreateModuleSchema,
  SetModuleOwnersSchema,
  SlugSchema,
  UpdateModuleSchema,
} from '@harmoniq/core/dist/schemas/ResourceSchemas';
import { audit } from '../services/audit';
import { canWriteModule, ownersOf } from '../services/moduleAccess';
import { interceptForApproval } from '../services/approvals';
import { changeLinks } from '../services/links';
import { roleAllows, scopesAllow } from '../auth/permissions';
import { advanceRollout, clearedRollout, startRollout } from '../services/rollout';
import { GateResult, checkGate, enforceGate } from '../services/dependencyGate';
import { isValidBundle } from '@harmoniq/core/dist/validation/bundle';
import { workspaceStorageTarget } from '../adapters/storage/createStorage';
import { canAccessModule } from '../plugins/authenticate';
import { validateBundleSafely } from '../services/bundleValidator';
import { isFrozen } from '../services/manifestMutation';
import { buildManifest } from '../services/manifestBuilder';
import { diffManifests } from '@harmoniq/core/dist/manifest/diff';
import {
  deactivateActive,
  deactivateForRollback,
  endCanary,
  findCanary,
  findEnvironment,
  findPreviousGood,
  findVersionLabel,
  versionLabelConflict,
  resolveModule,
  versionDto,
} from '../services/modules';

type ModuleParams = { workspaceSlug: string; moduleRef: string };

/** B6: `?hostApp=` narrows a module slug that exists in several host apps. */
const hostAppQuery = (request: FastifyRequest) => {
  const value = (request.query as { hostApp?: unknown } | undefined)?.hostApp;
  return typeof value === 'string' && value ? value : undefined;
};
const json = (value: unknown) => (value ?? undefined) as Prisma.InputJsonValue | undefined;
const activeWhere = (remoteModuleId: string, environmentId: string) => ({
  remoteModuleId,
  environmentId,
  status: 'active' as const,
  deletedAt: null,
});

const moduleRoutes: FastifyPluginAsync = async (fastify) => {
  const { withTenant, mutations, quotas, usage } = fastify.container;
  const { config } = fastify;

  /**
   * The audit actor. ENV-FRZ-03: `X-Harmoniq-Freeze-Override: <reason>` lets a workspace
   * owner (never an API key) push this change through a freeze; the pipeline audits it.
   */
  const actor = (request: FastifyRequest) => {
    const header = request.headers[FREEZE_OVERRIDE_HEADER];
    const reason = (Array.isArray(header) ? header[0] : header)?.trim();
    // APR-18: an approved request's execution records its approval chain.
    const base = {
      principal: request.principal!,
      ip: request.ip,
      ...(request.approvalContext && { approval: request.approvalContext }),
    };
    if (!reason) return base;
    if (request.principal!.type !== 'user' || request.workspaceRole !== 'owner') {
      throw new ForbiddenError('Only workspace owners can override a freeze');
    }
    if (reason.length < 10) {
      throw new BadRequestError('Explain the freeze override (at least 10 characters)');
    }
    return { ...base, freezeOverride: reason.slice(0, 500) };
  };
  /** Whether the caller has `module:deploy` at all (before module ownership). */
  const mayDeploy = (request: FastifyRequest) => {
    const principal = request.principal!;
    return principal.type === 'apiKey'
      ? scopesAllow(principal.scopes, 'module:deploy')
      : !!request.workspaceRole && roleAllows(request.workspaceRole, 'module:deploy');
  };

  /**
   * Resolves the module. With `write`, enforces module ownership and module-scoped API
   * keys (RBAC-02..04); a refusal is audited (RBAC-06) in its own transaction, so it
   * survives the 403.
   */
  async function loadModule(
    request: FastifyRequest<{ Params: ModuleParams }>,
    opts: { write?: boolean } = {}
  ) {
    const workspace = request.workspace!;
    const principal = request.principal!;
    const { module, allowed } = await withTenant(workspace.id, async (tx) => {
      const module = await resolveModule(tx, request.params.moduleRef, hostAppQuery(request));
      const allowed = opts.write
        ? await canWriteModule(tx, principal, request.workspaceRole, module.id)
        : canAccessModule(principal, module.id);
      return { module, allowed };
    });
    if (!allowed) {
      if (opts.write) {
        await withTenant(workspace.id, (tx) =>
          audit(tx, workspace.id, actor(request), {
            action: 'module.unauthorized_attempt',
            resourceType: 'remoteModule',
            resourceId: module.id,
            metadata: { module: module.slug, method: request.method, path: request.url },
          })
        );
      }
      throw new ForbiddenError(
        principal.type === 'apiKey'
          ? 'API key is not scoped to this module'
          : `Only the owners of "${module.slug}" or workspace admins can change it`
      );
    }
    return module;
  }

  /**
   * Preview environments (M2.6): created on first deploy when the workspace allows it,
   * and their expiry pushed back on every later deploy. Permanent environments with the
   * same name are used as-is (never given an expiry).
   */
  async function ensurePreviewEnvironment(
    request: FastifyRequest,
    module: Awaited<ReturnType<typeof loadModule>>,
    slug: string,
    ttlHours: number
  ) {
    const workspace = request.workspace!;
    const expiresAt = new Date(Date.now() + ttlHours * 3_600_000);
    const existing = module.hostApp.Environments.find((e) => e.slug === slug);
    if (existing) {
      if (!existing.ephemeral) return existing;
      return withTenant(workspace.id, (tx) =>
        tx.environment.update({ where: { id: existing.id }, data: { expiresAt } })
      );
    }
    if (!workspace.allowEphemeralEnvironments) {
      throw new ForbiddenError('This workspace does not allow preview environments');
    }
    SlugSchema.parse(slug);
    const created = await withTenant(workspace.id, async (tx) => {
      const env = await tx.environment.create({
        data: { hostAppId: module.hostApp.id, slug, name: slug, ephemeral: true, expiresAt },
      });
      await audit(tx, workspace.id, actor(request), {
        action: 'environment.create',
        resourceType: 'environment',
        resourceId: env.id,
        metadata: { hostApp: module.hostApp.slug, slug, ephemeral: true, ttlHours },
      });
      return env;
    });
    module.hostApp.Environments.push(created);
    return created;
  }

  const targetFor = (
    request: FastifyRequest,
    module: Awaited<ReturnType<typeof loadModule>>,
    env: { id: string; slug: string }
  ) => ({ workspace: request.workspace!, hostApp: module.hostApp, environment: env });

  // ─── Reads ────────────────────────────────────────────────────────────────

  fastify.get<{ Params: { workspaceSlug: string } }>(
    '/api/workspaces/:workspaceSlug/modules',
    { preHandler: fastify.requireWorkspace('workspace:read') },
    async (request) => {
      const modules = await withTenant(request.workspace!.id, (tx) =>
        tx.remoteModule.findMany({
          orderBy: [{ hostApp: { slug: 'asc' } }, { slug: 'asc' }],
          include: {
            hostApp: { include: { Environments: { orderBy: { slug: 'asc' } } } },
            ModuleVersions: { where: { status: { in: ['active', 'canary'] }, deletedAt: null } },
            ModuleEnvStates: { where: { disabled: true } },
          },
        })
      );
      return {
        modules: modules.map((m) => ({
          id: m.id,
          name: m.name,
          slug: m.slug,
          description: m.description,
          hostApp: { slug: m.hostApp.slug, name: m.hostApp.name },
          environments: m.hostApp.Environments.map((env) => {
            const current = (status: 'active' | 'canary') =>
              m.ModuleVersions.find((v) => v.environmentId === env.id && v.status === status);
            const active = current('active');
            const canary = current('canary');
            const killed = m.ModuleEnvStates.find((d) => d.environmentId === env.id);
            return {
              slug: env.slug,
              name: env.name,
              frozen: isFrozen(env),
              active: active ? versionDto(active, env.slug) : null,
              canary: canary ? versionDto(canary, env.slug) : null,
              disabled: killed
                ? {
                    reason: killed.reason,
                    by: killed.updatedBy,
                    at: killed.updatedAt.toISOString(),
                  }
                : null,
            };
          }),
        })),
      };
    }
  );

  fastify.get<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef',
    { preHandler: fastify.requireWorkspace('workspace:read') },
    async (request) => {
      const m = await loadModule(request);
      const { killed, owners, canWrite } = await withTenant(request.workspace!.id, async (tx) => ({
        killed: await tx.moduleEnvState.findMany({
          where: { remoteModuleId: m.id, disabled: true },
        }),
        owners: await ownersOf(tx, m.id),
        // Lets the dashboard hide actions the registry would refuse (RBAC-02).
        canWrite:
          mayDeploy(request) &&
          (await canWriteModule(tx, request.principal!, request.workspaceRole, m.id)),
      }));
      return {
        id: m.id,
        name: m.name,
        slug: m.slug,
        description: m.description,
        specifier: m.specifier,
        owners,
        canWrite,
        // ORG-10: shared with the organization's other workspaces; owners decide.
        orgShared: m.orgShared,
        canShare: !!request.workspace!.organizationId && request.workspaceRole === 'owner',
        hostApp: { slug: m.hostApp.slug, name: m.hostApp.name },
        environments: m.hostApp.Environments.map((e) => {
          const state = killed.find((k) => k.environmentId === e.id);
          return {
            id: e.id,
            slug: e.slug,
            name: e.name,
            frozen: isFrozen(e),
            freezeReason: isFrozen(e) ? e.freezeReason : null,
            disabled: state ? { reason: state.reason, at: state.updatedAt.toISOString() } : null,
          };
        }),
      };
    }
  );

  // RBAC-01/05: module owners. Replacing them is an admin action.
  fastify.get<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/owners',
    { preHandler: fastify.requireWorkspace('workspace:read') },
    async (request) => {
      const m = await loadModule(request);
      return { owners: await withTenant(request.workspace!.id, (tx) => ownersOf(tx, m.id)) };
    }
  );

  fastify.put<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/owners',
    { preHandler: fastify.requireWorkspace('workspace:admin') },
    async (request) => {
      const { memberIds } = SetModuleOwnersSchema.parse(request.body);
      const m = await loadModule(request);
      const workspace = request.workspace!;
      const owners = await withTenant(workspace.id, async (tx) => {
        const members = await tx.workspaceMember.findMany({
          where: { id: { in: memberIds }, workspaceId: workspace.id },
        });
        if (members.length !== new Set(memberIds).size) {
          throw new BadRequestError('Unknown workspace member id');
        }
        await tx.moduleOwnership.deleteMany({ where: { remoteModuleId: m.id } });
        await tx.moduleOwnership.createMany({
          data: members.map((member) => ({
            workspaceId: workspace.id,
            remoteModuleId: m.id,
            workspaceMemberId: member.id,
          })),
        });
        const owners = await ownersOf(tx, m.id);
        await audit(tx, workspace.id, actor(request), {
          action: 'module.owners_update',
          resourceType: 'remoteModule',
          resourceId: m.id,
          metadata: { module: m.slug, owners: owners.map((o) => o.email) },
        });
        return owners;
      });
      return { owners };
    }
  );

  // VER-05: full deployment history, newest first, cursor-paginated.
  fastify.get<{
    Params: ModuleParams;
    Querystring: { environment?: string; cursor?: string; limit?: string };
  }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/versions',
    { preHandler: fastify.requireWorkspace('workspace:read') },
    async (request) => {
      const m = await loadModule(request);
      const env = request.query.environment ? findEnvironment(m, request.query.environment) : null;
      const limit = Math.min(Math.max(Number(request.query.limit) || 50, 1), 200);
      const versions = await withTenant(request.workspace!.id, (tx) =>
        tx.moduleVersion.findMany({
          where: { remoteModuleId: m.id, deletedAt: null, ...(env && { environmentId: env.id }) },
          orderBy: [{ deployedAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          ...(request.query.cursor && { cursor: { id: request.query.cursor }, skip: 1 }),
        })
      );
      const envSlug = new Map(m.hostApp.Environments.map((e) => [e.id, e.slug]));
      const page = versions.slice(0, limit);
      // APR-18: the approval chain behind versions created by an approved request.
      const approvals = await withTenant(request.workspace!.id, (tx) =>
        tx.deploymentRequest.findMany({
          where: { resultVersionId: { in: page.map((v) => v.id) } },
          include: { DeploymentApprovals: { orderBy: { decidedAt: 'asc' } } },
        })
      );
      const approvalOf = (versionId: string) => {
        const dr = approvals.find((a) => a.resultVersionId === versionId);
        return dr
          ? {
              requestId: dr.id,
              requestedBy: dr.requestedBy,
              bypassed: dr.bypassed,
              bypassJustification: dr.bypassJustification,
              changeTicket: dr.changeTicketId
                ? { id: dr.changeTicketId, url: dr.changeTicketUrl }
                : null,
              decisions: dr.DeploymentApprovals.map((a) => ({
                approverId: a.approverId,
                decision: a.decision,
                comment: a.comment,
                decidedAt: a.decidedAt.toISOString(),
              })),
            }
          : null;
      };
      return {
        versions: page.map((v) => ({
          ...versionDto(v, envSlug.get(v.environmentId)),
          approval: approvalOf(v.id),
        })),
        nextCursor: versions.length > limit ? page[page.length - 1].id : null,
      };
    }
  );

  // ─── Create ───────────────────────────────────────────────────────────────

  fastify.post<{ Params: { workspaceSlug: string } }>(
    '/api/workspaces/:workspaceSlug/modules',
    { preHandler: fastify.requireWorkspace('workspace:admin') },
    async (request, reply) => {
      const body = CreateModuleSchema.parse(request.body);
      const workspace = request.workspace!;
      await quotas.require({ workspaceId: workspace.id }, 'modules'); // PLN-04
      const created = await withTenant(workspace.id, async (tx) => {
        const hostApp = await tx.hostApp.findUnique({
          where: { workspaceId_slug: { workspaceId: workspace.id, slug: body.hostApp } },
        });
        if (!hostApp) throw new NotFoundError(`Host app "${body.hostApp}" not found`);
        const exists = await tx.remoteModule.findUnique({
          where: { hostAppId_slug: { hostAppId: hostApp.id, slug: body.slug } },
        });
        if (exists)
          throw new ConflictError(`Module "${body.slug}" already exists in "${hostApp.slug}"`);
        const module = await tx.remoteModule.create({
          data: {
            workspaceId: workspace.id,
            hostAppId: hostApp.id,
            name: body.name,
            slug: body.slug,
            description: body.description,
          },
        });
        await tx.auditEvent.create({
          data: {
            workspaceId: workspace.id,
            actorId: request.principal!.id,
            actorType: request.principal!.type,
            action: 'module.create',
            resourceType: 'module',
            resourceId: module.id,
            metadata: { slug: module.slug, hostApp: hostApp.slug },
            ip: request.ip,
          },
        });
        return module;
      });
      return reply.code(201).send(created);
    }
  );

  fastify.patch<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef',
    { preHandler: fastify.requireWorkspace('workspace:admin') },
    async (request) => {
      const body = UpdateModuleSchema.parse(request.body);
      const module = await loadModule(request);
      const workspace = request.workspace!;

      const { updated, auditEventId } = await withTenant(workspace.id, async (tx) => {
        const updated = await tx.remoteModule.update({ where: { id: module.id }, data: body });
        const event = await audit(tx, workspace.id, actor(request), {
          action: 'module.update',
          resourceType: 'module',
          resourceId: module.id,
          metadata: body,
        });
        return { updated, auditEventId: event.id };
      });

      // The specifier is part of every manifest of this host app: re-snapshot and publish.
      if (body.specifier !== undefined) {
        for (const environment of module.hostApp.Environments) {
          await mutations.rebuild(
            { workspace, hostApp: module.hostApp, environment },
            auditEventId
          );
        }
      }
      return {
        id: updated.id,
        name: updated.name,
        slug: updated.slug,
        description: updated.description,
        specifier: updated.specifier,
      };
    }
  );

  // IaC-02: delete a module that serves nothing (no active or canary version anywhere).
  fastify.delete<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef',
    { preHandler: fastify.requireWorkspace('workspace:admin') },
    async (request, reply) => {
      const module = await loadModule(request);
      const workspace = request.workspace!;
      await withTenant(workspace.id, async (tx) => {
        const live = await tx.moduleVersion.count({
          where: {
            remoteModuleId: module.id,
            status: { in: ['active', 'canary'] },
            deletedAt: null,
          },
        });
        if (live) {
          throw new ConflictError(
            `"${module.slug}" still serves versions; roll it back or switch it off everywhere first`
          );
        }
        await tx.remoteModule.delete({ where: { id: module.id } });
        await audit(tx, workspace.id, actor(request), {
          action: 'module.delete',
          resourceType: 'module',
          resourceId: module.id,
          metadata: { slug: module.slug, hostApp: module.hostApp.slug },
        });
      });
      return reply.code(204).send();
    }
  );

  // ─── Upload ───────────────────────────────────────────────────────────────

  /**
   * BYOB-07/09: the workspace's own bucket when it has one, otherwise the instance
   * default. A workspace bucket that can't be built is a 503, never a fallback.
   */
  async function deployStorage(workspaceId: string) {
    const byob = await withTenant(workspaceId, (tx) =>
      tx.workspaceStorageConfig.findUnique({ where: { workspaceId } })
    );
    if (!byob) return { target: fastify.container.instanceStorage, byob: null };
    try {
      return { target: workspaceStorageTarget(byob, config.encryptionKey), byob };
    } catch (err) {
      throw new StorageUnavailableError(`Workspace storage: ${(err as Error).message}`);
    }
  }

  fastify.post<{ Params: ModuleParams; Body: { contentType?: string; extension?: string } }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/upload-url',
    { preHandler: fastify.requireWorkspace('module:deploy') },
    async (request) => {
      const module = await loadModule(request, { write: true });
      const { target, byob } = await deployStorage(request.workspace!.id);
      if (!target) throw new BadRequestError('No storage is configured for this workspace');

      // `extension` becomes part of an object key: allow only a short alphanumeric suffix.
      const { contentType, extension } = request.body ?? {};
      const safeExtension = /^[a-z0-9]{1,8}$/i.test(extension ?? '') ? extension : 'js';
      const key = `${target.prefix}modules/${module.id}/${Date.now()}.${safeExtension}`;
      let uploadUrl: string;
      try {
        uploadUrl = await target.storage.getUploadUrl(key, contentType || 'application/javascript');
      } catch (err) {
        // BYOB-09: the workspace's bucket failed; never fall back to shared storage.
        if (byob) throw new StorageUnavailableError(`Workspace storage: ${(err as Error).message}`);
        throw new BadRequestError(
          `The instance storage can't issue upload URLs: ${(err as Error).message}`
        );
      }
      return {
        uploadUrl,
        key,
        // BYOB-08: where the object is served (CDN prefix), to deploy with.
        url: target.publicUrl(key),
        ...(byob?.provider === 'AZURE' && { headers: { 'x-ms-blob-type': 'BlockBlob' } }),
      };
    }
  );

  // ─── Deploy ───────────────────────────────────────────────────────────────

  fastify.post<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/deploy',
    {
      // MT-12: per workspace, by plan.
      config: {
        rateLimit: {
          timeWindow: '1 minute',
          keyGenerator: (req: FastifyRequest) =>
            `deploy:${(req.params as ModuleParams).workspaceSlug}`,
          max: async (req: FastifyRequest) =>
            fastify.container.settings.rateLimits().deploy[
              await fastify.container.plans.planOf({
                slug: (req.params as ModuleParams).workspaceSlug,
              })
            ],
        },
      },
      preHandler: fastify.requireWorkspace('module:deploy'),
    },
    async (request, reply) => {
      const body = DeployRequestSchema.parse(request.body);
      const module = await loadModule(request, { write: true });
      const workspace = request.workspace!;
      // BYOB-08/10/14: bundles uploaded to the workspace bucket are served from its CDN
      // prefix; a URL elsewhere is allowed but flagged; the deploy records where it went.
      const { byob } = await deployStorage(workspace.id);
      const storageWarnings: string[] = [];
      if (byob?.cdnPrefix) {
        const cdn = byob.cdnPrefix.replace(/\/$/, '');
        if (body.storagePath) {
          body.url = `${cdn}/${body.storagePath.replace(/^\//, '')}`;
        } else if (!body.url.startsWith(`${cdn}/`)) {
          storageWarnings.push(
            `The URL is not under the workspace's CDN prefix (${cdn}); is it the right bucket?`
          );
        }
      }
      const env =
        body.ephemeral && !body.dryRun
          ? await ensurePreviewEnvironment(
              request,
              module,
              body.environment,
              body.ephemeral.ttlHours
            )
          : findEnvironment(module, body.environment);

      // VAL-02/03: dry runs always validate; real deploys when HARMONIQ_VALIDATE_BUNDLES=1.
      const validation =
        body.dryRun || fastify.container.settings.bundles().validate
          ? await validateBundleSafely(body.url, body.integrity, {
              allowHttp: !config.isProduction,
            })
          : null;

      if (body.dryRun) {
        const projected = await withTenant(workspace.id, async (tx) => {
          const current = await buildManifest(tx, {
            workspaceSlug: workspace.slug,
            hostApp: module.hostApp,
            environment: env,
          });
          const next = {
            modules: [
              ...current.manifest.modules.filter((m) => m.name !== module.slug),
              {
                name: module.slug,
                url: body.url,
                integrity: body.integrity,
                version: body.version,
              },
            ],
          };
          const gate = await checkGate(tx, {
            hostApp: module.hostApp,
            environmentId: env.id,
            module,
            dependencies: body.dependencies,
            exposes: body.exposes,
          });
          const label = await findVersionLabel(tx, module.id, env.id, body);
          return { diff: diffManifests(current.manifest, next), gate, label };
        });
        return {
          dryRun: true,
          validation: {
            ...validation!,
            dependencyConflicts: projected.gate.dependencyConflicts,
            removedExposes: projected.gate.removedExposes,
            blockedByGate: projected.gate.blocking,
            ...(projected.label.conflict && {
              versionConflict: {
                versionId: projected.label.conflict.id,
                url: projected.label.conflict.url,
                integrity: projected.label.conflict.integrity,
              },
            }),
          },
          frozen: isFrozen(env),
          projectedDiff: projected.diff,
        };
      }

      if (validation && !isValidBundle(validation)) {
        throw new ValidationError('Bundle failed validation', { validation });
      }

      // B5: a retried deploy of the artifact that is already active changes nothing; the
      // same label with another artifact is refused unless forced. (Checked again under the
      // environment lock below.)
      const label = await withTenant(workspace.id, (tx) =>
        findVersionLabel(tx, module.id, env.id, body)
      );
      if (label.conflict && !body.force) throw versionLabelConflict(body.version, label.conflict);
      if (label.active && !body.canary && !label.conflict) {
        return reply.code(200).send({ ...versionDto(label.active, env.slug), unchanged: true });
      }

      // USG-02: measured by validation when it ran, else as the uploader reported it.
      const sizeBytes = validation?.sizeBytes ?? body.sizeBytes ?? null;
      // PLN-04/05: before an approval request is made, and again when it executes.
      await quotas.require({ workspaceId: workspace.id }, 'deploysPerMonth');
      if (sizeBytes) await quotas.require({ workspaceId: workspace.id }, 'storageGb', sizeBytes);

      // APR-04: environments with an approval policy get a request instead.
      const pending = await interceptForApproval(fastify, request, {
        type: 'deploy',
        moduleId: module.id,
        environmentId: env.id,
        environment: env.slug,
      });
      if (pending) return reply.code(202).send(pending);

      let gate: GateResult = { dependencyConflicts: [], removedExposes: [], blocking: false };

      const { result, manifest, snapshotId } = await mutations.run(
        targetFor(request, module, env),
        actor(request),
        async (tx) => {
          const canary = body.canary;
          if (
            canary &&
            !(await tx.moduleVersion.count({ where: activeWhere(module.id, env.id) }))
          ) {
            throw new ConflictError(
              `No active version of "${module.slug}" in "${env.slug}" to run a canary against; deploy it normally first`
            );
          }
          // DEP-02/03: dependency conflicts and dropped exposes, unless forced.
          gate = await checkGate(tx, {
            hostApp: module.hostApp,
            environmentId: env.id,
            module,
            dependencies: body.dependencies,
            exposes: body.exposes,
          });
          enforceGate(gate, body.force);
          const reused = (await findVersionLabel(tx, module.id, env.id, body)).conflict;
          if (reused && !body.force) throw versionLabelConflict(body.version, reused);
          // A canary deploy replaces the running canary; a normal deploy ends it.
          const endedCanary = await endCanary(tx, module.id, env.id);
          if (!canary) await deactivateActive(tx, module.id, env.id);
          const version = await tx.moduleVersion.create({
            data: {
              workspaceId: workspace.id,
              remoteModuleId: module.id,
              environmentId: env.id,
              version: body.version,
              url: body.url,
              integrity: body.integrity,
              status: canary ? 'canary' : 'active',
              ...(canary?.rollout
                ? startRollout(canary.rollout)
                : { trafficPercent: canary?.trafficPercent }),
              ...(canary?.targeting?.length && { targeting: json(canary.targeting) }),
              activatedAt: canary ? null : new Date(),
              deployedBy: request.principal!.id,
              deployedByType: request.principal!.type,
              commitSha: body.commitSha,
              metadata: json(body.metadata),
              dependencies: json(body.dependencies),
              exposes: json(body.exposes),
              storagePath: body.storagePath,
              sizeBytes: sizeBytes === null ? null : BigInt(sizeBytes),
            },
          });
          return {
            result: version,
            audit: {
              action: gate.blocking || reused ? 'module.deploy_forced' : 'module.deploy',
              resourceType: 'moduleVersion',
              resourceId: version.id,
              metadata: {
                module: module.slug,
                environment: env.slug,
                version: version.version,
                url: version.url,
                ...(canary && {
                  canary: true,
                  trafficPercent: version.trafficPercent,
                  ...(canary.rollout && { rollout: canary.rollout }),
                }),
                ...(endedCanary && {
                  endedCanary: { versionId: endedCanary.id, version: endedCanary.version },
                }),
                ...(validation && { validation }), // VAL-05
                ...(gate.dependencyConflicts.length && {
                  dependencyConflicts: gate.dependencyConflicts,
                }),
                ...(gate.removedExposes.length && { removedExposes: gate.removedExposes }),
                ...(reused && {
                  versionReused: {
                    versionId: reused.id,
                    url: reused.url,
                    integrity: reused.integrity,
                  },
                }),
                ...(byob && { storageProvider: byob.provider, storageRegion: byob.region }),
              },
            },
            events: [
              {
                name: 'deploy.success',
                payload: {
                  module: module.slug,
                  version: version.version,
                  versionId: version.id,
                  url: version.url,
                  ...(canary && { canary: true, trafficPercent: version.trafficPercent }),
                },
              },
              ...(canary
                ? [
                    {
                      name: 'canary.started' as const,
                      payload: {
                        module: module.slug,
                        version: version.version,
                        versionId: version.id,
                        trafficPercent: version.trafficPercent,
                        ...(canary.rollout && { rollout: canary.rollout }),
                      },
                    },
                  ]
                : []),
            ],
          };
        }
      );

      fastify.metricMeters.deployCount.add(1);
      usage.deployed(workspace.id);
      const previewUrl = module.hostApp.previewUrlTemplate?.replace(
        '{environment}',
        encodeURIComponent(env.slug)
      );
      const warnings = [
        ...(gate.removedExposes.length
          ? [`Removes exposed modules: ${gate.removedExposes.join(', ')}`]
          : []),
        ...(gate.blocking ? ['Deployed despite the dependency gate (forced)'] : []),
        ...storageWarnings,
      ];
      return reply.code(201).send({
        ...versionDto(result, env.slug),
        manifestEtag: manifest.etag,
        snapshotId,
        ...changeLinks(fastify.config, {
          workspace: request.workspace!.slug,
          hostApp: module.hostApp.slug,
          environment: env.slug,
          snapshotId,
        }),
        ...(warnings.length && { warnings }),
        ...(previewUrl && { previewUrl }),
      });
    }
  );

  // ─── Rollback (VER-04) ────────────────────────────────────────────────────

  fastify.post<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/rollback',
    { preHandler: fastify.requireWorkspace('module:deploy') },
    async (request, reply) => {
      const body = RollbackRequestSchema.parse(request.body);
      const module = await loadModule(request, { write: true });
      const env = findEnvironment(module, body.environment);
      const pending = await interceptForApproval(fastify, request, {
        type: 'rollback',
        moduleId: module.id,
        environmentId: env.id,
        environment: env.slug,
      });
      if (pending) return reply.code(202).send(pending);

      const warnings: string[] = [];
      const { result, manifest, snapshotId } = await mutations.run(
        targetFor(request, module, env),
        actor(request),
        async (tx) => {
          const scope = { remoteModuleId: module.id, environmentId: env.id, deletedAt: null };
          const current = await tx.moduleVersion.findFirst({
            where: { ...scope, status: 'active' },
          });

          const target = body.versionId
            ? await tx.moduleVersion.findFirst({ where: { ...scope, id: body.versionId } })
            : body.version
              ? await tx.moduleVersion.findFirst({
                  where: { ...scope, version: body.version, status: { not: 'canary' } },
                  orderBy: { deployedAt: 'desc' },
                })
              : // "previous": the last good version before the current one (B3).
                await findPreviousGood(tx, module.id, env.id, current);

          if (!target) throw new NotFoundError('No version to roll back to in this environment');
          if (target.status === 'active')
            throw new ConflictError(`${target.version} is already active`);
          if (target.status === 'canary') {
            throw new ConflictError('Cannot roll back to a canary version; promote it instead');
          }

          await deactivateForRollback(tx, module.id, env.id);
          // Naming a version that was rolled back before is the operator's call: it counts
          // as good again (rolledBackAt cleared), with a warning in the response.
          const activated = await tx.moduleVersion.update({
            where: { id: target.id },
            data: { status: 'active', activatedAt: new Date(), rolledBackAt: null },
          });
          if (target.rolledBackAt) {
            warnings.push(
              `${target.version} was rolled back on ${target.rolledBackAt.toISOString()}`
            );
          }
          return {
            result: activated,
            audit: {
              action: 'module.rollback',
              resourceType: 'moduleVersion',
              resourceId: activated.id,
              metadata: {
                module: module.slug,
                environment: env.slug,
                fromVersion: current?.version ?? null,
                fromVersionId: current?.id ?? null,
                toVersion: activated.version,
              },
            },
            events: [
              {
                name: 'rollback.executed',
                payload: {
                  module: module.slug,
                  fromVersion: current?.version ?? null,
                  toVersion: activated.version,
                  versionId: activated.id,
                },
              },
            ],
          };
        }
      );
      return {
        ...versionDto(result, env.slug),
        manifestEtag: manifest.etag,
        snapshotId,
        ...(warnings.length && { warnings }),
      };
    }
  );

  // ─── Promote (PRO-01..06) ─────────────────────────────────────────────────

  fastify.post<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/promote',
    { preHandler: fastify.requireWorkspace('module:deploy') },
    async (request, reply) => {
      const body = PromoteRequestSchema.parse(request.body);
      if (body.fromEnvironment === body.toEnvironment) {
        throw new BadRequestError('fromEnvironment and toEnvironment must differ');
      }
      const module = await loadModule(request, { write: true });
      const from = findEnvironment(module, body.fromEnvironment);
      const to = findEnvironment(module, body.toEnvironment);
      const pending = await interceptForApproval(fastify, request, {
        type: 'promote',
        moduleId: module.id,
        environmentId: to.id,
        environment: to.slug,
      });
      if (pending) return reply.code(202).send(pending);
      const workspace = request.workspace!;
      // A promote is a new version: it counts as a deploy (PLN-04, USG-01).
      await quotas.require({ workspaceId: workspace.id }, 'deploysPerMonth');

      // The freeze check in the pipeline applies to the target environment (PRO-03).
      const { result, manifest, snapshotId } = await mutations.run(
        targetFor(request, module, to),
        actor(request),
        async (tx) => {
          const source = await tx.moduleVersion.findFirst({
            where: {
              remoteModuleId: module.id,
              environmentId: from.id,
              deletedAt: null,
              ...(body.versionId ? { id: body.versionId } : { status: 'active' }),
            },
          });
          if (!source) throw new NotFoundError(`No version to promote in "${from.slug}"`);
          // The same gate as a deploy, against the target environment's modules.
          const gate = await checkGate(tx, {
            hostApp: module.hostApp,
            environmentId: to.id,
            module,
            dependencies: source.dependencies as Record<string, string> | null,
            exposes: source.exposes as Record<string, string> | null,
          });
          enforceGate(gate, body.force);
          // B5: the label must not already name another artifact in the target environment.
          const reused = (await findVersionLabel(tx, module.id, to.id, source)).conflict;
          if (reused && !body.force) throw versionLabelConflict(source.version, reused);

          await deactivateActive(tx, module.id, to.id);
          // The exact artifact that was tested: same URL, integrity and metadata.
          const promoted = await tx.moduleVersion.create({
            data: {
              workspaceId: workspace.id,
              remoteModuleId: module.id,
              environmentId: to.id,
              version: source.version,
              url: source.url,
              integrity: source.integrity,
              storagePath: source.storagePath,
              commitSha: source.commitSha,
              metadata: json(source.metadata),
              dependencies: json(source.dependencies),
              exposes: json(source.exposes),
              status: 'active',
              activatedAt: new Date(),
              deployedBy: request.principal!.id,
              deployedByType: request.principal!.type,
              promotedFromId: source.id,
              promotedFromEnv: from.slug,
            },
          });
          return {
            result: promoted,
            audit: {
              action: 'module.promote',
              resourceType: 'moduleVersion',
              resourceId: promoted.id,
              metadata: {
                module: module.slug,
                version: promoted.version,
                fromEnvironmentId: from.id,
                toEnvironmentId: to.id,
                fromEnvironment: from.slug,
                toEnvironment: to.slug,
                sourceVersionId: source.id,
                ...(gate.blocking && {
                  forced: true,
                  dependencyConflicts: gate.dependencyConflicts,
                  removedExposes: gate.removedExposes,
                }),
                ...(reused && {
                  forced: true,
                  versionReused: {
                    versionId: reused.id,
                    url: reused.url,
                    integrity: reused.integrity,
                  },
                }),
              },
            },
            events: [
              {
                name: 'module.promoted',
                payload: {
                  module: module.slug,
                  version: promoted.version,
                  fromEnvironment: from.slug,
                  toEnvironment: to.slug,
                  versionId: promoted.id,
                },
              },
            ],
          };
        }
      );
      usage.deployed(workspace.id);
      return reply.code(201).send({
        ...versionDto(result, to.slug),
        manifestEtag: manifest.etag,
        snapshotId,
        ...changeLinks(fastify.config, {
          workspace: request.workspace!.slug,
          hostApp: module.hostApp.slug,
          environment: to.slug,
          snapshotId,
        }),
      });
    }
  );

  // ─── Kill switch (M3.6) ───────────────────────────────────────────────────

  // Hosts stop loading the module at their next manifest fetch. An emergency control:
  // it works in frozen environments.
  fastify.put<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/kill-switch',
    { preHandler: fastify.requireWorkspace('module:deploy') },
    async (request) => {
      const body = KillSwitchRequestSchema.parse(request.body);
      const module = await loadModule(request, { write: true });
      const env = findEnvironment(module, body.environment);
      const workspace = request.workspace!;

      const { result, manifest, snapshotId } = await mutations.run(
        targetFor(request, module, env),
        actor(request),
        async (tx) => {
          const state = await tx.moduleEnvState.upsert({
            where: {
              remoteModuleId_environmentId: { remoteModuleId: module.id, environmentId: env.id },
            },
            create: {
              workspaceId: workspace.id,
              remoteModuleId: module.id,
              environmentId: env.id,
              disabled: body.disabled,
              reason: body.disabled ? body.reason : null,
              updatedBy: request.principal!.id,
            },
            update: {
              disabled: body.disabled,
              reason: body.disabled ? body.reason : null,
              updatedBy: request.principal!.id,
            },
          });
          const change = {
            module: module.slug,
            disabled: state.disabled,
            ...(state.reason && { reason: state.reason }),
          };
          return {
            result: state,
            audit: {
              action: body.disabled ? 'module.disable' : 'module.enable',
              resourceType: 'remoteModule',
              resourceId: module.id,
              metadata: { ...change, environment: env.slug },
            },
            events: [
              { name: body.disabled ? 'module.disabled' : 'module.enabled', payload: change },
            ],
          };
        },
        { ignoreFreeze: true }
      );
      return {
        module: module.slug,
        environment: env.slug,
        disabled: result.disabled,
        reason: result.reason,
        manifestEtag: manifest.etag,
        snapshotId,
      };
    }
  );

  // ─── Canary (CAN-01..05) ──────────────────────────────────────────────────

  // Sets the traffic of the running canary, or makes an earlier version the canary.
  fastify.put<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/canary',
    { preHandler: fastify.requireWorkspace('module:deploy') },
    async (request, reply) => {
      const body = SetCanaryRequestSchema.parse(request.body);
      const module = await loadModule(request, { write: true });
      const env = findEnvironment(module, body.environment);
      const pending = await interceptForApproval(fastify, request, {
        type: 'canary_traffic',
        moduleId: module.id,
        environmentId: env.id,
        environment: env.slug,
      });
      if (pending) return reply.code(202).send(pending);

      const { result, manifest, snapshotId } = await mutations.run(
        targetFor(request, module, env),
        actor(request),
        async (tx) => {
          const current = await findCanary(tx, module.id, env.id);

          if (!body.versionId || body.versionId === current?.id) {
            if (!current) {
              throw new NotFoundError(
                `No canary of "${module.slug}" in "${env.slug}"; deploy one with a canary or pass versionId`
              );
            }
            const percent = body.trafficPercent ?? current.trafficPercent ?? 0;
            const rules = body.targeting ?? (current.targeting as unknown[] | null) ?? [];
            if (percent === 0 && !rules.length) {
              throw new BadRequestError('A canary at 0% needs targeting rules');
            }
            const updated = await tx.moduleVersion.update({
              where: { id: current.id },
              data: {
                // Setting traffic by hand takes over from a staged rollout.
                ...(body.trafficPercent !== undefined && {
                  trafficPercent: body.trafficPercent,
                  ...clearedRollout,
                }),
                ...(body.targeting && {
                  targeting: body.targeting.length ? json(body.targeting) : Prisma.DbNull,
                }),
              },
            });
            const change = {
              module: module.slug,
              version: updated.version,
              versionId: updated.id,
              fromTrafficPercent: current.trafficPercent,
              trafficPercent: updated.trafficPercent,
              ...(body.targeting && { targeting: body.targeting }),
            };
            return {
              result: updated,
              audit: {
                action: 'canary.update',
                resourceType: 'moduleVersion',
                resourceId: updated.id,
                metadata: { ...change, environment: env.slug },
              },
              events: [{ name: 'canary.updated', payload: change }],
            };
          }

          const target = await tx.moduleVersion.findFirst({
            where: {
              id: body.versionId,
              remoteModuleId: module.id,
              environmentId: env.id,
              deletedAt: null,
            },
          });
          if (!target) throw new NotFoundError('Version not found in this environment');
          if (target.status === 'active') {
            throw new ConflictError(`${target.version} is the active version`);
          }
          if (!(await tx.moduleVersion.count({ where: activeWhere(module.id, env.id) }))) {
            throw new ConflictError('No active version to run a canary against');
          }
          if (body.trafficPercent === 0 && !body.targeting?.length) {
            throw new BadRequestError('A canary at 0% needs targeting rules');
          }
          const ended = await endCanary(tx, module.id, env.id);
          const started = await tx.moduleVersion.update({
            where: { id: target.id },
            data: {
              status: 'canary',
              trafficPercent: body.trafficPercent,
              targeting: body.targeting?.length ? json(body.targeting) : Prisma.DbNull,
              ...clearedRollout,
            },
          });
          const change = {
            module: module.slug,
            version: started.version,
            versionId: started.id,
            trafficPercent: started.trafficPercent,
            ...(body.targeting?.length && { targeting: body.targeting }),
          };
          return {
            result: started,
            audit: {
              action: 'canary.start',
              resourceType: 'moduleVersion',
              resourceId: started.id,
              metadata: {
                ...change,
                environment: env.slug,
                ...(ended && { endedCanary: { versionId: ended.id, version: ended.version } }),
              },
            },
            events: [{ name: 'canary.started', payload: change }],
          };
        }
      );
      return { ...versionDto(result, env.slug), manifestEtag: manifest.etag, snapshotId };
    }
  );

  // CAN-04: the canary becomes the active version for everyone.
  fastify.post<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/canary/promote',
    { preHandler: fastify.requireWorkspace('module:deploy') },
    async (request, reply) => {
      const body = CanaryActionRequestSchema.parse(request.body);
      const module = await loadModule(request, { write: true });
      const env = findEnvironment(module, body.environment);
      const pending = await interceptForApproval(fastify, request, {
        type: 'canary_promote',
        moduleId: module.id,
        environmentId: env.id,
        environment: env.slug,
      });
      if (pending) return reply.code(202).send(pending);

      const { result, manifest, snapshotId } = await mutations.run(
        targetFor(request, module, env),
        actor(request),
        async (tx) => {
          const canary = await findCanary(tx, module.id, env.id);
          if (!canary) throw new NotFoundError(`No canary of "${module.slug}" in "${env.slug}"`);
          const previous = await tx.moduleVersion.findFirst({
            where: activeWhere(module.id, env.id),
          });
          await deactivateActive(tx, module.id, env.id);
          const promoted = await tx.moduleVersion.update({
            where: { id: canary.id },
            data: {
              status: 'active',
              trafficPercent: null,
              targeting: Prisma.DbNull,
              activatedAt: new Date(),
              ...clearedRollout,
            },
          });
          const change = {
            module: module.slug,
            version: promoted.version,
            versionId: promoted.id,
            fromVersion: previous?.version ?? null,
            trafficPercent: canary.trafficPercent,
          };
          return {
            result: promoted,
            audit: {
              action: 'canary.promote',
              resourceType: 'moduleVersion',
              resourceId: promoted.id,
              metadata: {
                ...change,
                environment: env.slug,
                ...(body.reason && { reason: body.reason }),
              },
            },
            events: [{ name: 'canary.promoted', payload: change }],
          };
        }
      );
      return { ...versionDto(result, env.slug), manifestEtag: manifest.etag, snapshotId };
    }
  );

  // STG-05: move a staged rollout to its next band now, skipping the gate.
  fastify.post<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/canary/advance',
    { preHandler: fastify.requireWorkspace('module:deploy') },
    async (request, reply) => {
      const body = CanaryActionRequestSchema.parse(request.body);
      const module = await loadModule(request, { write: true });
      const env = findEnvironment(module, body.environment);
      const pending = await interceptForApproval(fastify, request, {
        type: 'canary_advance',
        moduleId: module.id,
        environmentId: env.id,
        environment: env.slug,
      });
      if (pending) return reply.code(202).send(pending);
      const { result, manifest, snapshotId } = await advanceRollout(
        { mutations },
        { workspace: request.workspace!, hostApp: module.hostApp, environment: env, module },
        actor(request),
        { manual: true }
      );
      return { ...versionDto(result, env.slug), manifestEtag: manifest.etag, snapshotId };
    }
  );

  // CAN-04: everyone goes back to the active version.
  fastify.post<{ Params: ModuleParams }>(
    '/api/workspaces/:workspaceSlug/modules/:moduleRef/canary/abort',
    { preHandler: fastify.requireWorkspace('module:deploy') },
    async (request, reply) => {
      const body = CanaryActionRequestSchema.parse(request.body);
      const module = await loadModule(request, { write: true });
      const env = findEnvironment(module, body.environment);
      const pending = await interceptForApproval(fastify, request, {
        type: 'canary_abort',
        moduleId: module.id,
        environmentId: env.id,
        environment: env.slug,
      });
      if (pending) return reply.code(202).send(pending);

      const { result, manifest, snapshotId } = await mutations.run(
        targetFor(request, module, env),
        actor(request),
        async (tx) => {
          const canary = await endCanary(tx, module.id, env.id, { rolledBack: true });
          if (!canary) throw new NotFoundError(`No canary of "${module.slug}" in "${env.slug}"`);
          const change = {
            module: module.slug,
            version: canary.version,
            versionId: canary.id,
            trafficPercent: canary.trafficPercent,
            ...(body.reason && { reason: body.reason }),
          };
          return {
            result: { ...canary, status: 'inactive' as const, trafficPercent: null },
            audit: {
              action: 'canary.abort',
              resourceType: 'moduleVersion',
              resourceId: canary.id,
              metadata: { ...change, environment: env.slug },
            },
            events: [{ name: 'canary.rolled_back', payload: change }],
          };
        }
      );
      return { ...versionDto(result, env.slug), manifestEtag: manifest.etag, snapshotId };
    }
  );
};

export default moduleRoutes;
