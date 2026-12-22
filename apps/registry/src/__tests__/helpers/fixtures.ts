// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'crypto';
import { FastifyInstance } from 'fastify';
import type { Role } from '@prisma/client';
import { displayPrefix, formatApiKey, generateApiKeySecret } from '../../auth/apiKeys';
import { signAccessToken } from '../../auth/tokens';

/**
 * Isolated test data, created through the system role. Every fixture gets unique slugs
 * and emails, and `cleanup()` removes only what it created — tests never wipe shared tables.
 */
export class Fixtures {
  private workspaceIds: string[] = [];
  private userIds: string[] = [];

  constructor(private app: FastifyInstance) {}

  private get db() {
    return this.app.container.systemDb;
  }

  async user(opts: { instanceAdmin?: boolean } = {}) {
    const user = await this.db.user.create({
      data: { email: `user-${randomUUID()}@test.local`, name: 'Test User' },
    });
    this.userIds.push(user.id);
    if (opts.instanceAdmin) {
      await this.db.instanceAdmin.create({ data: { userId: user.id, grantedBy: 'test' } });
    }
    return user;
  }

  /** Workspace with one host app (`portal`), `staging` + `production` envs and one module. */
  async workspace() {
    const suffix = randomUUID().slice(0, 8);
    const workspace = await this.db.workspace.create({
      data: { slug: `ws-${suffix}`, name: `Workspace ${suffix}` },
    });
    this.workspaceIds.push(workspace.id);

    const hostApp = await this.db.hostApp.create({
      data: {
        workspaceId: workspace.id,
        name: 'Portal',
        slug: 'portal',
        isDefault: true,
        Environments: {
          create: [
            { name: 'Staging', slug: 'staging' },
            { name: 'Production', slug: 'production', isDefault: true },
          ],
        },
      },
      include: { Environments: true },
    });
    const module = await this.module(workspace.id, hostApp.id, 'checkout');

    return { workspace, hostApp, module };
  }

  async module(workspaceId: string, hostAppId: string, slug: string) {
    return this.db.remoteModule.create({
      data: { workspaceId, hostAppId, name: slug, slug },
    });
  }

  async member(workspaceId: string, userId: string, role: Role, opts: { joined?: boolean } = {}) {
    return this.db.workspaceMember.create({
      data: {
        workspaceId,
        userId,
        role,
        joinedAt: opts.joined === false ? null : new Date(),
      },
    });
  }

  /** PPL-01: a pending invitation (its token is unknown: accepted by signing in). */
  async invite(
    scope: { workspaceId: string } | { organizationId: string },
    email: string,
    role: string
  ) {
    return this.db.invitation.create({
      data: {
        ...scope,
        email: email.toLowerCase(),
        role,
        tokenHash: `test-${randomUUID()}`,
        invitedBy: 'test',
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      },
    });
  }

  /** Returns the raw key, as a CI system would hold it. */
  async apiKey(
    workspaceId: string,
    opts: {
      scopes?: string[];
      moduleIds?: string[];
      expiresAt?: Date;
      revokedAt?: Date;
      gracePeriodEnd?: Date;
    } = {}
  ) {
    const creator = await this.user();
    const { secret, keyHash } = await generateApiKeySecret();
    const record = await this.db.apiKey.create({
      data: {
        workspaceId,
        name: 'test key',
        keyHash,
        prefix: 'pending',
        scopes: opts.scopes ?? ['deploy:write'],
        moduleIds: opts.moduleIds ?? [],
        expiresAt: opts.expiresAt,
        revokedAt: opts.revokedAt,
        gracePeriodEnd: opts.gracePeriodEnd,
        createdBy: creator.id,
      },
    });
    await this.db.apiKey.update({
      where: { id: record.id },
      data: { prefix: displayPrefix(record.id) },
    });
    return { raw: formatApiKey(record.id, secret), record };
  }

  async session(user: { id: string; email: string }) {
    // As a sign-in does, this counts as a re-authentication now (INST-32).
    return signAccessToken(
      { userId: user.id, email: user.email, reauthAt: Date.now() },
      this.app.config.jwtSecret
    );
  }

  /**
   * DOM-01: `domain`, verified by DNS for a workspace or organization (as if its TXT record
   * checked out). Tenant SSO and SCIM only accept emails on such domains (H-1). Removed
   * with its owner; verifying a domain another tenant verified fails (unique).
   */
  async verifiedDomain(
    owner: { workspaceId: string } | { organizationId: string },
    domain: string
  ) {
    const name = domain.trim().toLowerCase();
    return this.db.verifiedDomain.create({
      data: {
        ...owner,
        domain: name,
        token: randomUUID(),
        verifiedAt: new Date(),
        verifiedDomain: name,
        lastCheckedAt: new Date(),
        createdBy: 'test',
      },
    });
  }

  async cleanup() {
    // Workspace deletion cascades to everything tenant-scoped.
    await this.db.workspace.deleteMany({ where: { id: { in: this.workspaceIds } } });
    await this.db.user.deleteMany({ where: { id: { in: this.userIds } } });
  }
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
