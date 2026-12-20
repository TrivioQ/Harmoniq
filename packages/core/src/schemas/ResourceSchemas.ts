// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';

/** Lowercase, digits and inner hyphens. Slugs appear in URLs and cache-key patterns. */
export const SlugSchema = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'Use lowercase letters, digits and hyphens');

export const CreateWorkspaceSchema = z.object({
  name: z.string().min(1).max(120),
  slug: SlugSchema,
  /**
   * Also create a `default` host app (staging + production) to deploy to at once. Without
   * it the workspace starts empty, and the first host app created becomes the default.
   */
  defaultHostApp: z.boolean().optional().default(false),
});

/**
 * TLC-05: a workspace created in an organization may name its owners (invited by email).
 * Org keys (IaC-01) create workspaces without a user, so this is how they get owners.
 */
export const CreateOrgWorkspaceSchema = CreateWorkspaceSchema.extend({
  owners: z.array(z.string().trim().toLowerCase().email().max(320)).max(20).default([]),
});

// ─── Organizations (ORG-01..15) ─────────────────────────────────────────────

/** PPL-08: org_billing (plan and usage, read-only) and org_auditor (audit, settings, people; read-only). */
export const OrgRoleSchema = z.enum(['org_admin', 'org_member', 'org_billing', 'org_auditor']);
export type OrgRole = z.infer<typeof OrgRoleSchema>;

export const CreateOrganizationSchema = z.object({
  name: z.string().min(1).max(120),
  slug: SlugSchema,
});

export const UpdateOrganizationSchema = z.object({ name: z.string().min(1).max(120) });

export const AddOrgMemberSchema = z.object({
  email: z.string().email().max(320),
  role: OrgRoleSchema.default('org_member'),
});

export const UpdateOrgMemberSchema = z.object({ role: OrgRoleSchema });

/** ORG-13: org keys reach all of the org's workspaces, or only the listed ones / modules. */
export const CreateOrgApiKeySchema = z.object({
  name: z.string().min(1).max(120),
  scopes: z
    .array(z.enum(['manifest:read', 'deploy:write', 'admin']))
    .min(1)
    .default(['deploy:write']),
  workspaces: z.array(SlugSchema).max(100).default([]),
  moduleIds: z.array(z.string().min(1)).max(500).default([]),
  expiresAt: z.coerce.date().optional(),
});

export const CreateHostAppSchema = z.object({
  name: z.string().min(1).max(120),
  slug: SlugSchema,
  description: z.string().max(500).optional(),
  /** Environments created with the host app. */
  environments: z.array(SlugSchema).default(['staging', 'production']),
});

export const CreateEnvironmentSchema = z.object({
  name: z.string().min(1).max(120),
  slug: SlugSchema,
});

/** Rename an environment, or make it the host app's default (the others stop being it). */
export const UpdateEnvironmentSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  isDefault: z.literal(true).optional(),
});

export const CreateModuleSchema = z.object({
  hostApp: SlugSchema,
  name: z.string().min(1).max(120),
  slug: SlugSchema,
  description: z.string().max(500).optional(),
});

/** npm-style specifier for import maps, e.g. `@acme/checkout` (IMP-03). */
export const SpecifierSchema = z
  .string()
  .max(214)
  .regex(
    /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/,
    'Use an npm-style name such as @acme/checkout'
  );

export const UpdateModuleSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).nullable().optional(),
  /** null resets to the module slug. */
  specifier: SpecifierSchema.nullable().optional(),
});

export const UpdateWorkspaceSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  allowEphemeralEnvironments: z.boolean().optional(),
});

export const UpdateHostAppSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).nullable().optional(),
  /** e.g. `https://staging.acme.com/?harmoniq-env={environment}`; null removes it. */
  previewUrlTemplate: z
    .string()
    .url()
    .refine((v) => v.includes('{environment}'), 'Must contain {environment}')
    .nullable()
    .optional(),
  /** M3.7: package → semver range the host shares with every module; null removes. */
  sharedDependencies: z.record(z.string(), z.string().min(1).max(200)).nullable().optional(),
  /** M3.7: reject deploys that drop an exposed module the active version had. */
  strictExposes: z.boolean().optional(),
});

/** RBAC-01: replace a module's owners (workspace member ids); `[]` makes it ownerless. */
export const SetModuleOwnersSchema = z.object({
  memberIds: z.array(z.string().min(1)).max(100),
});
