// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0
/* eslint-disable no-restricted-syntax -- MT-09: the signed-in user's own account (User is global, not tenant data) */

import { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '@harmoniq/core/dist/errors/AppError';
import { IdentityError } from '@harmoniq/core/dist/ports/IdentityProvider';
import { ssoScope } from '../plugins/authenticate';
import { deleteAccount } from '../services/accountDeletion';
import { REAUTH_WINDOW_MS } from '../services/adminAccess';
import { type AuthService, MfaLockedError } from '../services/authService';
import { openSecret, sealSecret } from '../services/crypto';
import {
  hashRecoveryCode,
  newRecoveryCodes,
  newTotpSecret,
  otpauthUrl,
  verifyTotp,
} from '../services/totp';

/**
 * M-3: routes that check a second-factor code, per user (or address before sign-in): 20
 * a minute, on top of the per-account lockout. Runs after authentication to see the user.
 */
const SECOND_FACTOR_LIMIT = {
  rateLimit: {
    max: 20,
    timeWindow: '1 minute',
    hook: 'preHandler' as const,
    keyGenerator: (request: FastifyRequest) =>
      `2fa:${request.principal?.type === 'user' ? request.principal.id : request.ip}`,
  },
};

const DeleteAccountSchema = z.object({
  /** The account's email address, typed again. */
  confirm: z.string().trim().toLowerCase(),
});

const CodeSchema = z.object({ code: z.string().trim().min(6).max(32) });
const EnableSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'A 6-digit code'),
  /** The current session, upgraded to `mfa` once enrolled (the dashboard sends it). */
  refreshToken: z.string().min(1).max(200).optional(),
});

/**
 * SES-02/03: the signed-in user's own sessions and second factor (`/api/me/*`). Only for
 * user sessions; each acts on the caller alone.
 */
export function accountRoutes(fastify: FastifyInstance, auth: AuthService) {
  const { systemDb, logger, settings } = fastify.container;
  const { encryptionKey } = fastify.config;
  const user = { preHandler: fastify.authenticate };
  const secondFactor = { preHandler: fastify.authenticate, config: SECOND_FACTOR_LIMIT };

  const me = (request: FastifyRequest) => {
    const principal = request.principal!;
    if (principal.type !== 'user') throw new BadRequestError('This needs a user session');
    return principal;
  };
  /**
   * H-1: the account itself (second factor, re-authentication) is never managed from a
   * session a workspace's or organization's IdP vouched for: that IdP's admins control
   * what it asserts. Sign in another way to change it.
   */
  const ownAccount = (request: FastifyRequest) => {
    const principal = me(request);
    if (ssoScope(principal)) {
      throw new AppError(
        'SSO_SCOPED',
        'This session comes from a single sign-on and cannot change the account; sign in another way',
        403
      );
    }
    return principal;
  };
  /** H-1: a single sign-on session sees and ends only sessions from that same sign-on. */
  const sessionScope = (principal: ReturnType<typeof me>) =>
    ssoScope(principal) ? principal.provider : undefined;
  const client = (request: FastifyRequest) => ({
    ip: request.ip,
    userAgent: request.headers['user-agent'],
  });

  // ─── Sessions (SES-02) ────────────────────────────────────────────────────

  fastify.get('/api/me/sessions', user, async (request) => {
    const principal = me(request);
    return {
      sessions: await auth.listSessions(principal.id, principal.sessionId, sessionScope(principal)),
    };
  });

  fastify.delete<{ Params: { id: string } }>(
    '/api/me/sessions/:id',
    user,
    async (request, reply) => {
      const principal = me(request);
      if (!(await auth.endSession(principal.id, request.params.id, sessionScope(principal)))) {
        throw new NotFoundError('Session not found');
      }
      fastify.forgetSession(request.params.id);
      logger.info(`auth.session_ended user=${principal.id} reason=user`);
      return reply.code(204).send();
    }
  );

  /** Ends every other session (`?includeCurrent=true`: this one too). */
  fastify.delete<{ Querystring: { includeCurrent?: string } }>(
    '/api/me/sessions',
    user,
    async (request) => {
      const principal = me(request);
      const keep = request.query.includeCurrent === 'true' ? undefined : principal.sessionId;
      const only = sessionScope(principal);
      const sessions = await auth.listSessions(principal.id, undefined, only);
      const ended = await auth.endSessions(principal.id, keep, only);
      for (const s of sessions) if (s.id !== keep) fastify.forgetSession(s.id);
      logger.info(`auth.sessions_ended user=${principal.id} count=${ended}`);
      return { ended };
    }
  );

  // ─── Your data (L-9: GDPR Art. 15, 17, 20) ──────────────────────────────────

  /** Everything the instance holds about the signed-in user, as JSON (no secrets). */
  fastify.get('/api/me/export', user, async (request, reply) => {
    const principal = ownAccount(request);
    const u = await systemDb.user.findUniqueOrThrow({
      where: { id: principal.id },
      select: {
        id: true,
        email: true,
        name: true,
        avatarUrl: true,
        createdAt: true,
        lastLoginAt: true,
        mfaEnabledAt: true,
        Identities: {
          select: { provider: true, email: true, createdAt: true, lastUsedAt: true },
        },
        WorkspaceMembers: {
          select: { role: true, joinedAt: true, workspace: { select: { slug: true, name: true } } },
        },
        OrganizationMembers: {
          select: { role: true, organization: { select: { slug: true, name: true } } },
        },
        ApiKeys: {
          select: {
            name: true,
            prefix: true,
            scopes: true,
            createdAt: true,
            lastUsedAt: true,
            expiresAt: true,
            revokedAt: true,
            workspace: { select: { slug: true } },
          },
        },
        InstanceAdmin: { select: { role: true, createdAt: true, revokedAt: true } },
      },
    });
    const [sessions, signIns] = await Promise.all([
      auth.listSessions(principal.id, principal.sessionId),
      systemDb.signInEvent.findMany({
        where: { OR: [{ userId: u.id }, { email: u.email }] },
        select: {
          method: true,
          success: true,
          reason: true,
          ip: true,
          userAgent: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 1000,
      }),
    ]);
    const {
      Identities,
      WorkspaceMembers,
      OrganizationMembers,
      ApiKeys,
      InstanceAdmin,
      ...profile
    } = u;
    logger.info(`auth.account_exported user=${u.id}`);
    return reply
      .header('Content-Disposition', 'attachment; filename="harmoniq-account.json"')
      .header('Cache-Control', 'no-store')
      .send({
        exportedAt: new Date().toISOString(),
        profile: { ...profile, mfaEnabled: !!profile.mfaEnabledAt },
        identities: Identities,
        workspaces: WorkspaceMembers.map((m) => ({
          ...m.workspace,
          role: m.role,
          joinedAt: m.joinedAt,
        })),
        organizations: OrganizationMembers.map((m) => ({ ...m.organization, role: m.role })),
        apiKeys: ApiKeys.map(({ workspace, ...k }) => ({ ...k, workspace: workspace.slug })),
        instanceAdmin: InstanceAdmin,
        sessions,
        signIns,
      });
  });

  /**
   * Erases the signed-in user's account (GDPR Art. 17), as an instance admin can. Needs the
   * email typed again and a recent sign-in or re-authentication; refused while the user is
   * the last owner or admin of anything (transfer first). Audit events keep only the id.
   */
  fastify.delete('/api/me', user, async (request, reply) => {
    const principal = ownAccount(request);
    const { confirm } = DeleteAccountSchema.parse(request.body ?? {});
    if (confirm !== principal.email.toLowerCase()) {
      throw new BadRequestError('Type your email address to confirm');
    }
    if (!principal.reauthAt || Date.now() - principal.reauthAt > REAUTH_WINDOW_MS) {
      throw new AppError(
        'REAUTH_REQUIRED',
        'Confirm it is you (sign in again, or re-authenticate) before deleting your account',
        403
      );
    }
    await deleteAccount(systemDb, principal.id);
    fastify.forgetApiKeys();
    if (principal.sessionId) fastify.forgetSession(principal.sessionId);
    await systemDb.instanceAuditEvent.create({
      data: {
        actorType: 'user',
        actorId: principal.id,
        action: 'user.self_delete',
        resourceType: 'user',
        resourceId: principal.id,
        ip: request.ip,
      },
    });
    logger.info(`auth.account_deleted user=${principal.id}`);
    return reply.code(204).send();
  });

  // ─── Re-authentication (INST-32) ──────────────────────────────────────────

  /**
   * Proves it is still you with a code (TOTP or recovery): this session's new tokens count
   * as re-authenticated now, for destructive admin actions. Without MFA, sign in again.
   */
  fastify.post('/api/auth/reauth', secondFactor, async (request, reply) => {
    const principal = ownAccount(request);
    const body = z
      .object({ code: z.string().trim().min(6).max(32), refreshToken: z.string().min(1).max(200) })
      .parse(request.body);
    try {
      const session = await auth.reauthenticate(
        principal.id,
        body.refreshToken,
        body.code,
        client(request)
      );
      if (!session) throw new NotFoundError('This session has ended; sign in again');
      return session;
    } catch (err) {
      if (err instanceof MfaLockedError) {
        return reply
          .code(429)
          .header('Retry-After', String(err.retryAfterSeconds))
          .send({ error: { code: 'MFA_LOCKED', message: err.message } });
      }
      if (err instanceof IdentityError) {
        return reply
          .code(401)
          .send({ error: { code: err.code.toUpperCase(), message: err.message } });
      }
      throw err;
    }
  });

  // ─── Multi-factor authentication (SES-03) ─────────────────────────────────

  const account = (id: string) => systemDb.user.findUniqueOrThrow({ where: { id } });
  /** M-3: a code check; a locked second factor answers 429 with `Retry-After`. */
  const codeMatches = async (u: Awaited<ReturnType<typeof account>>, code: string) => {
    try {
      return await auth.checkSecondFactor(u, code);
    } catch (err) {
      if (err instanceof MfaLockedError) {
        throw new AppError('MFA_LOCKED', err.message, 429, {
          retryAfterSeconds: err.retryAfterSeconds,
        });
      }
      throw err;
    }
  };

  fastify.get('/api/me/mfa', user, async (request) => {
    const u = await account(ownAccount(request).id);
    return {
      enabled: !!u.mfaEnabledAt,
      enabledAt: u.mfaEnabledAt?.toISOString() ?? null,
      recoveryCodesLeft: u.mfaEnabledAt ? u.mfaRecoveryCodes.length : 0,
      // This session passed a second factor.
      sessionVerified: !!me(request).mfa,
    };
  });

  /** A new secret to scan (replaces an unfinished setup); MFA is on after `enable`. */
  fastify.post('/api/me/mfa/setup', user, async (request) => {
    const principal = ownAccount(request);
    const u = await account(principal.id);
    if (u.mfaEnabledAt) throw new ConflictError('MFA is already on; turn it off first');
    const secret = newTotpSecret();
    await systemDb.user.update({
      where: { id: u.id },
      data: { mfaSecretSealed: sealSecret(secret, encryptionKey), mfaLastStep: null },
    });
    return { secret, otpauthUrl: otpauthUrl(secret, u.email, settings.branding().name) };
  });

  /** Confirms the app works with a code; returns recovery codes (shown once). */
  fastify.post('/api/me/mfa/enable', secondFactor, async (request) => {
    const principal = ownAccount(request);
    const body = EnableSchema.parse(request.body);
    const u = await account(principal.id);
    if (u.mfaEnabledAt) throw new ConflictError('MFA is already on');
    if (!u.mfaSecretSealed) throw new ConflictError('Start the setup first');
    const step = verifyTotp(openSecret(u.mfaSecretSealed, encryptionKey), body.code);
    if (step === null)
      throw new BadRequestError('That code is not valid; check the app and the clock');
    const recoveryCodes = newRecoveryCodes();
    await systemDb.user.update({
      where: { id: u.id },
      data: {
        mfaEnabledAt: new Date(),
        mfaLastStep: step,
        mfaRecoveryCodes: recoveryCodes.map(hashRecoveryCode),
      },
    });
    logger.info(`auth.mfa_enabled user=${u.id}`);
    const session = body.refreshToken
      ? await auth.upgradeSession(u.id, body.refreshToken, client(request))
      : null;
    return { enabled: true, recoveryCodes, session };
  });

  /** New recovery codes (the old ones stop working); needs a current code. */
  fastify.post('/api/me/mfa/recovery-codes', secondFactor, async (request) => {
    const { code } = CodeSchema.parse(request.body);
    const u = await account(ownAccount(request).id);
    if (!u.mfaEnabledAt) throw new ConflictError('MFA is off');
    if (!(await codeMatches(u, code))) throw new ForbiddenError('That code is not valid');
    const recoveryCodes = newRecoveryCodes();
    await systemDb.user.update({
      where: { id: u.id },
      data: { mfaRecoveryCodes: recoveryCodes.map(hashRecoveryCode) },
    });
    logger.info(`auth.mfa_recovery_codes_replaced user=${u.id}`);
    return { recoveryCodes };
  });

  /** Turns MFA off; needs a current code or a recovery code. */
  fastify.delete('/api/me/mfa', secondFactor, async (request, reply) => {
    const { code } = CodeSchema.parse(request.body ?? {});
    const u = await account(ownAccount(request).id);
    if (!u.mfaEnabledAt) throw new ConflictError('MFA is off');
    if (!(await codeMatches(u, code))) throw new ForbiddenError('That code is not valid');
    await systemDb.user.update({
      where: { id: u.id },
      data: {
        mfaEnabledAt: null,
        mfaSecretSealed: null,
        mfaRecoveryCodes: [],
        mfaLastStep: null,
        mfaFailedAttempts: 0,
        mfaLockouts: 0,
        mfaLockedUntil: null,
      },
    });
    logger.info(`auth.mfa_disabled user=${u.id}`);
    return reply.code(204).send();
  });
}
