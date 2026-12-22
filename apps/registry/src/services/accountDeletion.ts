// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import type { PrismaClient } from '@prisma/client';
import { ConflictError } from '@harmoniq/core/dist/errors/AppError';

/** Why an account can't be erased yet: someone else must take over first. */
export interface DeletionBlockers {
  /** Workspaces where the user is the only joined owner. */
  lastOwnerOf: string[];
  /** Organizations where the user is the only admin. */
  lastAdminOf: string[];
  /** The user is the instance's last active instance owner. */
  lastInstanceOwner: boolean;
}

/**
 * What stops erasing `userId`: being the last owner of a workspace, the last admin of an
 * organization, or the last instance owner, so nothing is left without anyone in charge.
 */
export async function deletionBlockers(
  db: PrismaClient,
  userId: string
): Promise<DeletionBlockers> {
  const owned = await db.workspaceMember.findMany({
    where: { userId, role: 'owner', joinedAt: { not: null }, workspace: { deletedAt: null } },
    include: { workspace: { select: { slug: true } } },
  });
  const lastOwnerOf: string[] = [];
  for (const m of owned) {
    const owners = await db.workspaceMember.count({
      where: { workspaceId: m.workspaceId, role: 'owner', joinedAt: { not: null } },
    });
    if (owners <= 1) lastOwnerOf.push(m.workspace.slug);
  }
  const adminOf = await db.organizationMember.findMany({
    where: { userId, role: 'org_admin', organization: { deletedAt: null } },
    include: { organization: { select: { slug: true } } },
  });
  const lastAdminOf: string[] = [];
  for (const m of adminOf) {
    const admins = await db.organizationMember.count({
      where: { organizationId: m.organizationId, role: 'org_admin' },
    });
    if (admins <= 1) lastAdminOf.push(m.organization.slug);
  }
  const grant = await db.instanceAdmin.findUnique({ where: { userId } });
  const lastInstanceOwner =
    !!grant &&
    !grant.revokedAt &&
    grant.role === 'instance_owner' &&
    (await db.instanceAdmin.count({
      where: {
        revokedAt: null,
        role: 'instance_owner',
        userId: { not: userId },
        user: { suspendedAt: null },
      },
    })) === 0;
  return { lastOwnerOf, lastAdminOf, lastInstanceOwner };
}

/**
 * Erases a user (GDPR Art. 17): the account, its identities, sessions, memberships, API
 * keys, admin grant and SCIM links (cascades). Throws `ConflictError` while someone else
 * must take over first. Audit events keep the user's id, never their email (L-9).
 */
export async function deleteAccount(db: PrismaClient, userId: string): Promise<void> {
  const { lastOwnerOf, lastAdminOf, lastInstanceOwner } = await deletionBlockers(db, userId);
  if (lastOwnerOf.length || lastAdminOf.length || lastInstanceOwner) {
    const parts = [
      lastOwnerOf.length && `last owner of ${lastOwnerOf.join(', ')}`,
      lastAdminOf.length && `last admin of ${lastAdminOf.join(', ')}`,
      lastInstanceOwner && 'last instance owner',
    ].filter(Boolean);
    throw new ConflictError(`Transfer ownership first: ${parts.join('; ')}`, {
      lastOwnerOf,
      lastAdminOf,
      lastInstanceOwner,
    });
  }
  const { email } = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true },
  });
  await db.$transaction([
    // Sign-in events stay for their 90 days (security), without the email.
    db.signInEvent.updateMany({
      where: { OR: [{ userId }, { email }] },
      data: { email: null },
    }),
    db.user.delete({ where: { id: userId } }),
  ]);
}
