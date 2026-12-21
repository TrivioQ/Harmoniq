// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { signAccessToken } from '../auth/tokens';
import { AuthService } from '../services/authService';
import { sealSecret } from '../services/crypto';
import { Fixtures, bearer } from './helpers/fixtures';

/** L-9 (security audit 2026-12): users export and erase their own data (GDPR Art. 15–20). */
describe('Your data: export and deletion (L-9)', () => {
  let app: FastifyInstance;
  let fx: Fixtures;
  const run = randomUUID().slice(0, 8);
  const db = () => app.container.systemDb;
  const api = (token: string, method: 'GET' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: bearer(token) });

  /** A signed-in user (email sign-in) with a session, a workspace and an API key. */
  async function person(opts: { owner?: boolean } = {}) {
    const email = `l9-${randomUUID().slice(0, 8)}-${run}@example.com`;
    const auth = new AuthService(db(), app.config.jwtSecret, app.container.logger);
    const session = (await auth.completeLogin(
      { providerUserId: email, email, emailVerified: true },
      'email',
      { ip: '203.0.113.9', userAgent: 'Test/1.0' }
    )) as { accessToken: string };
    const user = await db().user.findUniqueOrThrow({ where: { email } });
    const { workspace } = await fx.workspace();
    await fx.member(workspace.id, user.id, opts.owner ? 'owner' : 'developer');
    const key = await fx.apiKey(workspace.id);
    await db().apiKey.update({ where: { id: key.record.id }, data: { createdBy: user.id } });
    return { user, email, workspace, token: session.accessToken };
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    fx = new Fixtures(app);
  });

  afterAll(async () => {
    await db().user.deleteMany({ where: { email: { endsWith: `-${run}@example.com` } } });
    await fx.cleanup();
    await app.close();
  });

  it('exports what the instance holds about the user, without secrets', async () => {
    const { user, email, workspace, token } = await person();
    await db().user.update({
      where: { id: user.id },
      data: {
        mfaSecretSealed: sealSecret('JBSWY3DPEHPK3PXP', app.config.encryptionKey),
        mfaEnabledAt: new Date(),
        mfaRecoveryCodes: ['recovery-hash-1'],
      },
    });
    const res = await api(token, 'GET', '/api/me/export');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    const data = res.json();
    expect(data.profile).toMatchObject({ id: user.id, email, mfaEnabled: true });
    expect(data.identities).toEqual([expect.objectContaining({ provider: 'email', email })]);
    expect(data.workspaces).toEqual([
      expect.objectContaining({ slug: workspace.slug, role: 'developer' }),
    ]);
    expect(data.apiKeys).toEqual([expect.objectContaining({ workspace: workspace.slug })]);
    expect(data.sessions).toEqual([
      expect.objectContaining({ ip: '203.0.113.9', userAgent: 'Test/1.0' }),
    ]);
    // No secret of any kind.
    for (const leak of ['enc:v1:', 'recovery-hash-1', 'keyHash', 'tokenHash', 'mfaSecret']) {
      expect(res.body, leak).not.toContain(leak);
    }
  });

  it('erases the account after a confirmation and a recent sign-in', async () => {
    const { user, email, token } = await person();
    // Wrong confirmation.
    const unconfirmed = await api(token, 'DELETE', '/api/me', { confirm: 'someone@else.com' });
    expect(unconfirmed.statusCode).toBe(400);
    // Signed in too long ago.
    const stale = await signAccessToken(
      { userId: user.id, email, reauthAt: Date.now() - 11 * 60_000 },
      app.config.jwtSecret
    );
    const old = await api(stale, 'DELETE', '/api/me', { confirm: email });
    expect(old.statusCode).toBe(403);
    expect(old.json().error.code).toBe('REAUTH_REQUIRED');
    // A session from a tenant's IdP can't erase the account.
    const scoped = await signAccessToken(
      { userId: user.id, email, provider: 'oidc:some-ws', reauthAt: Date.now() },
      app.config.jwtSecret
    );
    const viaSso = await api(scoped, 'DELETE', '/api/me', { confirm: email });
    expect(viaSso.json().error.code).toBe('SSO_SCOPED');

    const res = await api(token, 'DELETE', '/api/me', { confirm: email.toUpperCase() });
    expect(res.statusCode).toBe(204);
    expect(await db().user.findUnique({ where: { id: user.id } })).toBeNull();
    expect(await db().identity.count({ where: { userId: user.id } })).toBe(0);
    expect(await db().apiKey.count({ where: { createdBy: user.id, revokedAt: null } })).toBe(0);
    // Sign-in events stay for their retention, without the email.
    expect(await db().signInEvent.count({ where: { email } })).toBe(0);
    // Recorded with the id only.
    const event = await db().instanceAuditEvent.findFirst({
      where: { action: 'user.self_delete', resourceId: user.id },
    });
    expect(event).toBeTruthy();
    expect(
      JSON.stringify(event, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
    ).not.toContain(email);
    // The access token stops at once.
    expect((await api(token, 'GET', '/api/me')).statusCode).toBe(401);
  });

  it('refuses while the user is the last owner of a workspace', async () => {
    const { user, email, workspace, token } = await person({ owner: true });
    const res = await api(token, 'DELETE', '/api/me', { confirm: email });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.details).toMatchObject({ lastOwnerOf: [workspace.slug] });
    expect(await db().user.findUnique({ where: { id: user.id } })).not.toBeNull();
  });
});
