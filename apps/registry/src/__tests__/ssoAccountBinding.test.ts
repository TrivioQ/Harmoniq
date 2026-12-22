// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { ssoBindingReport } from '../services/adminRecovery';
import { AuthService } from '../services/authService';
import { Fixtures, bearer } from './helpers/fixtures';
import { mockIdp } from './helpers/mockOidc';
import { IDP, mockSamlIdp, requestIdOf } from './helpers/mockSaml';

/**
 * H-1 (security audit 2026-12): a workspace's or organization's own IdP controls what it
 * asserts, so it may only sign in (and link to) accounts on domains that tenant verified.
 * Otherwise any workspace admin could point an IdP at another tenant's user, enrol MFA on
 * their account, read and end their sessions.
 */
describe('Tenant SSO account binding (H-1)', () => {
  let app: FastifyInstance;
  let fx: Fixtures;
  let idp: Awaited<ReturnType<typeof mockIdp>>;
  let saml: Awaited<ReturnType<typeof mockSamlIdp>>;
  const run = randomUUID().slice(0, 8);
  const attackerDomain = `atk-${run}.example.test`;
  const victimDomain = `vic-${run}.example.test`;
  const org = `atk-org-${run}`;
  const redirectUri = 'http://localhost:3000/api/auth/callback/sso';
  let ws = '';
  let workspaceId = '';
  let attacker = '';
  let victim: { id: string; email: string };

  const db = () => app.container.systemDb;
  const api = (
    as: string | null,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object
  ) => app.inject({ method, url, payload, headers: as ? bearer(as) : {} });

  /** Start → IdP → callback through an OIDC provider id. */
  async function oidcLogin(provider: string, email: string) {
    const verifier = randomBytes(32).toString('base64url');
    const start = await api(null, 'POST', `/api/auth/${provider}/start`, {
      state: randomBytes(16).toString('base64url'),
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      redirectUri,
    });
    expect(start.statusCode).toBe(200);
    const code = idp.authorize(start.json().authorizationUrl, {
      sub: `idp-${email}`,
      email,
      email_verified: true,
    });
    return api(null, 'POST', `/api/auth/${provider}/callback`, {
      code,
      codeVerifier: verifier,
      redirectUri,
    });
  }

  /** SP-initiated SAML through the workspace's ACS; SAML always asserts verified emails. */
  async function samlLogin(email: string) {
    const sp = {
      acs: `http://localhost:4000/auth/saml/${ws}/acs`,
      entityId: `http://localhost:4000/auth/saml/${ws}/metadata`,
    };
    const state = randomBytes(16).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const start = await api(null, 'POST', `/api/auth/saml:${ws}/start`, {
      state,
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      redirectUri,
    });
    expect(start.statusCode).toBe(200);
    const xml = saml.response(sp, {
      email,
      inResponseTo: requestIdOf(start.json().authorizationUrl),
    });
    const acs = await app.inject({
      method: 'POST',
      url: `/auth/saml/${ws}/acs`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        SAMLResponse: Buffer.from(xml).toString('base64'),
        RelayState: state,
      }).toString(),
    });
    expect(acs.statusCode).toBe(303);
    const code = new URL(acs.headers.location as string).searchParams.get('code')!;
    return api(null, 'POST', `/api/auth/saml:${ws}/callback`, {
      code,
      codeVerifier: verifier,
      redirectUri,
    });
  }

  const identitiesOf = (userId: string) =>
    db().identity.findMany({ where: { userId }, select: { provider: true } });

  beforeAll(async () => {
    idp = await mockIdp();
    saml = await mockSamlIdp();
    app = await buildApp();
    await app.ready();
    fx = new Fixtures(app);

    // The victim: an account on a domain their own workspace verified.
    const home = await fx.workspace();
    await fx.verifiedDomain({ workspaceId: home.workspace.id }, victimDomain);
    victim = await db().user.create({ data: { email: `victim@${victimDomain}` } });

    // The attacker: owner of a workspace with its own IdP, listing the victim's domain as
    // trusted (anyone can list any domain) and verifying only its own.
    const { workspace } = await fx.workspace();
    ws = workspace.slug;
    workspaceId = workspace.id;
    await fx.verifiedDomain({ workspaceId }, attackerDomain);
    const owner = await fx.user();
    await fx.member(workspaceId, owner.id, 'owner');
    attacker = await fx.session(owner);
    expect(
      (
        await api(attacker, 'PUT', `/api/workspaces/${ws}/sso/oidc`, {
          issuer: idp.issuer,
          clientId: 'harmoniq',
          clientSecret: 'idp-secret-1234',
          trustedDomains: [attackerDomain, victimDomain],
          defaultRole: 'viewer',
        })
      ).statusCode
    ).toBe(200);
    expect(
      (
        await api(attacker, 'PUT', `/api/workspaces/${ws}/sso/saml`, {
          idpEntityId: IDP,
          idpSsoUrl: `${IDP}/sso`,
          idpCert: saml.cert.replace(/-----[A-Z ]+-----|\s/g, ''),
          attributeMapping: { email: 'mail' },
          trustedDomains: [attackerDomain, victimDomain],
        })
      ).statusCode
    ).toBe(200);

    // The same attacker runs an organization with its own IdP.
    expect(
      (await api(attacker, 'POST', '/api/orgs', { name: 'Attacker Org', slug: org })).statusCode
    ).toBe(201);
    expect(
      (
        await api(attacker, 'PUT', `/api/orgs/${org}/sso/oidc`, {
          issuer: idp.issuer,
          clientId: 'org-client',
          clientSecret: 'org-secret-12345',
          trustedDomains: [victimDomain],
        })
      ).statusCode
    ).toBe(200);
  });

  afterAll(async () => {
    await db().workspace.deleteMany({ where: { organization: { slug: org } } });
    await db().organization.deleteMany({ where: { slug: org } });
    await db().user.deleteMany({
      where: {
        OR: [
          { email: { endsWith: `@${attackerDomain}` } },
          { email: { endsWith: `@${victimDomain}` } },
        ],
      },
    });
    await fx.cleanup();
    await app.close();
    await idp.close();
  });

  it("refuses a workspace OIDC sign-in as another tenant's user", async () => {
    const res = await oidcLogin(`oidc:${ws}`, victim.email);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('EMAIL_DOMAIN_NOT_VERIFIED');
    expect(await identitiesOf(victim.id)).toEqual([]);
    expect(await db().workspaceMember.count({ where: { workspaceId, userId: victim.id } })).toBe(0);
    // The attempt is recorded as a failed sign-in.
    const event = await db().signInEvent.findFirst({
      where: { email: victim.email, method: `oidc:${ws}` },
      orderBy: { createdAt: 'desc' },
    });
    expect(event).toMatchObject({ success: false, reason: 'email_domain_not_verified' });
  });

  it("refuses a workspace SAML sign-in as another tenant's user", async () => {
    const res = await samlLogin(victim.email);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('EMAIL_DOMAIN_NOT_VERIFIED');
    expect(await identitiesOf(victim.id)).toEqual([]);
  });

  it("refuses an organization OIDC sign-in as another tenant's user", async () => {
    const res = await oidcLogin(`org-oidc:${org}`, victim.email);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('EMAIL_DOMAIN_NOT_VERIFIED');
    expect(await identitiesOf(victim.id)).toEqual([]);
  });

  it('refuses an email on no verified domain at all, even a new one', async () => {
    const res = await oidcLogin(`oidc:${ws}`, `someone@unclaimed-${run}.example.test`);
    expect(res.statusCode).toBe(403);
    expect(
      await db().user.count({ where: { email: `someone@unclaimed-${run}.example.test` } })
    ).toBe(0);
  });

  it("signs in emails on the tenant's own verified domain (OIDC and SAML)", async () => {
    const viaOidc = await oidcLogin(`oidc:${ws}`, `ana@${attackerDomain}`);
    expect(viaOidc.statusCode).toBe(200);
    expect(viaOidc.json().user.email).toBe(`ana@${attackerDomain}`);
    const viaSaml = await samlLogin(`ben@${attackerDomain}`);
    expect(viaSaml.statusCode).toBe(200);
  });

  it("keeps a single sign-on session away from the account's MFA and other sessions", async () => {
    const email = `cara@${attackerDomain}`;
    const sso = (await oidcLogin(`oidc:${ws}`, email)).json();
    const user = await db().user.findUniqueOrThrow({ where: { email } });
    // The same person also signed in another way (e.g. email).
    const auth = new AuthService(db(), app.config.jwtSecret, app.container.logger);
    await auth.completeLogin({ providerUserId: email, email, emailVerified: true }, 'email');

    for (const [method, url, body] of [
      ['GET', '/api/me/mfa', undefined],
      ['POST', '/api/me/mfa/setup', undefined],
      ['POST', '/api/me/mfa/enable', { code: '123456' }],
      ['POST', '/api/me/mfa/recovery-codes', { code: '123456' }],
      ['DELETE', '/api/me/mfa', { code: '123456' }],
      ['POST', '/api/auth/reauth', { code: '123456', refreshToken: sso.refreshToken }],
    ] as const) {
      const res = await api(sso.accessToken, method, url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().error.code, `${method} ${url}`).toBe('SSO_SCOPED');
    }
    expect((await db().user.findUniqueOrThrow({ where: { id: user.id } })).mfaSecretSealed).toBe(
      null
    );

    // It sees and ends only sessions from its own sign-on.
    const listed = (await api(sso.accessToken, 'GET', '/api/me/sessions')).json().sessions;
    expect(listed.map((s: { provider: string }) => s.provider)).toEqual([`oidc:${ws}`]);
    const all = (await api(await fx.session(user), 'GET', '/api/me/sessions')).json().sessions;
    expect(all.map((s: { provider: string }) => s.provider).sort()).toEqual(
      ['email', `oidc:${ws}`].sort()
    );
    const emailSession = all.find((s: { provider: string }) => s.provider === 'email');
    expect(
      (await api(sso.accessToken, 'DELETE', `/api/me/sessions/${emailSession.id}`)).statusCode
    ).toBe(404);
    expect(
      (await api(sso.accessToken, 'DELETE', '/api/me/sessions?includeCurrent=true')).json()
    ).toEqual({ ended: 1 });
    const left = await db().refreshToken.count({
      where: { userId: user.id, revokedAt: null, provider: 'email' },
    });
    expect(left).toBe(1);
  });

  it('refuses SCIM provisioning of accounts outside verified domains', async () => {
    const token = (await api(attacker, 'POST', `/api/workspaces/${ws}/scim/token`)).json().token;
    const provision = (email: string) =>
      app.inject({
        method: 'POST',
        url: '/scim/v2/Users',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
        payload: JSON.stringify({
          schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
          userName: email,
          emails: [{ value: email, primary: true }],
          active: true,
        }),
      });
    const refused = await provision(victim.email);
    expect(refused.statusCode).toBe(403);
    expect(await db().scimUser.count({ where: { userId: victim.id } })).toBe(0);
    expect(await db().workspaceMember.count({ where: { workspaceId, userId: victim.id } })).toBe(0);
    expect((await provision(`dan@${attackerDomain}`)).statusCode).toBe(201);
  });

  it('stops identities whose domain is no longer verified', async () => {
    const email = `eli@${attackerDomain}`;
    expect((await oidcLogin(`oidc:${ws}`, email)).statusCode).toBe(200);
    await db().verifiedDomain.deleteMany({ where: { workspaceId, domain: attackerDomain } });
    try {
      const again = await oidcLogin(`oidc:${ws}`, email);
      expect(again.statusCode).toBe(403);
      expect(again.json().error.code).toBe('EMAIL_DOMAIN_NOT_VERIFIED');
    } finally {
      await fx.verifiedDomain({ workspaceId }, attackerDomain);
    }
  });

  it('reports links made before the fix for operators to review (sso-identities-audit)', async () => {
    // A link an IdP made before H-1 was fixed.
    await db().identity.create({
      data: {
        userId: victim.id,
        provider: `oidc:${ws}`,
        providerUserId: `legacy-${run}`,
        email: victim.email,
      },
    });
    const findings = (await ssoBindingReport(db())).filter((f) =>
      [`oidc:${ws}`, `saml:${ws}`, `workspace:${ws}`].includes(f.source)
    );
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'identity', source: `oidc:${ws}`, email: victim.email }),
    ]);
    await db().identity.deleteMany({ where: { userId: victim.id } });
  });

  it('fails closed when a tenant sign-in comes without a domain check', async () => {
    const auth = new AuthService(db(), app.config.jwtSecret, app.container.logger);
    const email = `fay@${attackerDomain}`;
    await expect(
      auth.completeLogin({ providerUserId: email, email, emailVerified: true }, `oidc:${ws}`)
    ).rejects.toMatchObject({ code: 'email_domain_not_verified' });
  });
});
