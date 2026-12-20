# Feature: Release Sets

> **Requirement IDs:** `REL-01` – `REL-10` (proposed)  
> **Status:** `planned`  
> **Phase:** Phase 10

Several module changes applied to one environment as a single atomic release: validated together, approved once, applied in one manifest change, rolled back in one call.

---

## Overview

Deploys are per module. When `cart` 2.0 and `checkout` 3.1 must change together (a new cart API that the new checkout calls), hosts can load the manifest between the two deploys and run a mixed set. Each change also needs its own approval, and a rollback is two separate rollbacks that can't be undone as a unit. The evaluation (G5) found no release-set or "train" concept in the API or docs.

Phase 1 laid the groundwork: every manifest mutation now holds its environment's row lock (B1), and one mutation produces one snapshot and one ETag change. A release set is a mutation that changes several modules in that one transaction.

**Who it serves:** teams whose modules share an API, release managers running scheduled trains, and approval-gated production environments.

## Requirements

| ID       | Requirement                                                                                                                                                             | Status     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `REL-01` | A release targets one host-app environment and lists module changes: deploy a new version, activate an existing one, or switch a module off.                            | 📋 Planned |
| `REL-02` | Applying a release changes every listed module in one transaction: one manifest snapshot, one ETag, one published copy, one parent audit event.                         | 📋 Planned |
| `REL-03` | Validation runs against the **resulting** set: bundles (VAL-02), the dependency gate (DEP-02) and contracts (CMP) are checked with all listed changes applied together. | 📋 Planned |
| `REL-04` | An environment with an approval policy holds the release as **one** request; approvers see every change.                                                                | 📋 Planned |
| `REL-05` | Rolling back a release restores, in one transaction, the versions that were active before it.                                                                           | 📋 Planned |
| `REL-06` | A release can be built up from several pipelines (one per module) under a shared name before it is applied.                                                             | 📋 Planned |
| `REL-07` | A release can be scheduled (`runAt`) like a scheduled operation, and promoted from one environment to another as a whole.                                               | 📋 Planned |
| `REL-08` | Freezes apply to the release as a whole; the kill switch stays per module.                                                                                              | 📋 Planned |
| `REL-09` | Webhooks: `release.created`, `release.applied`, `release.rolled_back`, `release.failed`.                                                                                | 📋 Planned |
| `REL-10` | A release MAY run as a canary: one cohort per user for the whole set, so a user gets all new versions or none.                                                          | 📋 Planned |

## Architecture Notes

### Staged versions

Today a deploy creates an `active` (or `canary`) `ModuleVersion`. Releases need versions registered **before** they go live, so each pipeline can upload and register its bundle independently. Add a `staged` status:

- `staged` versions are never in a manifest, are refused by rollback and promotion, and are kept by GC for a TTL (default 7 days, then soft-deleted).
- The B1 partial unique indexes cover `active` and `canary` only, so any number of staged versions may exist.
- Label rules (B5) apply: a staged version reserves its label for its artifact.

### Data model

```prisma
model Release {
  id            String    @id @default(cuid())
  workspaceId   String    // RLS key
  hostAppId     String
  environmentId String
  name          String    // e.g. "2026-12-train" or a CI-provided key; unique per environment while open
  status        String    // draft | pending_approval | scheduled | applied | rolled_back | failed | cancelled
  items         ReleaseItem[]
  before        Json?     // { moduleId: activeVersionId | null } captured at apply, for rollback
  createdBy     String
  appliedAt     DateTime?
  auditEventId  String?
  @@unique([environmentId, name])
  @@index([workspaceId])
}

model ReleaseItem {
  id          String  @id @default(cuid())
  workspaceId String
  releaseId   String
  moduleId    String
  action      String  // activate | disable
  versionId   String? // a staged or existing version (activate)
  @@unique([releaseId, moduleId])
  @@index([workspaceId])
}
```

### Applying

`POST /releases/:id/apply` runs one `ManifestMutations.run` for the environment:

1. Re-check the freeze (as every mutation does).
2. For each item: deactivate the module's active version, activate the item's version (`staged → active`, or an existing inactive version), or switch the module off.
3. Write one audit event `release.apply` with the items, then one snapshot. `afterCommit` publishes once (the CDN copy is a single object, so hosts flip atomically there too) and fires `release.applied` plus a `deploy.success` per item for existing integrations.

Validation (REL-03) runs inside the same transaction against the post-change set, so a gate that passes for each module alone but fails for the pair is caught. `force` is per release and audited.

### Approvals

`interceptForApproval` stores a `DeploymentRequest` for one module and one environment, then replays the original HTTP request after approval. Add the type `release` with `releaseId` instead of `moduleId`. Approval moves the release to `applied` by calling the apply service directly, not by replaying HTTP. Self-approval rules, bypass with justification and change tickets apply unchanged.

### Rollback

`POST /releases/:id/rollback` reactivates `before` in one transaction and marks the versions it replaced `rolledBackAt` (B3). If a listed module has changed since the release (another deploy), it returns 409 with the drift, unless `force`. With `force`, only modules still at the release's version are rolled back.

### Building a release from several pipelines (REL-06)

```bash
# in cart's pipeline
harmoniq deploy --module cart --env production --release 2.0.0 --url … --release-set train-42
# in checkout's pipeline
harmoniq deploy --module checkout --env production --release 3.1.0 --url … --release-set train-42
# release manager or a final CI job
harmoniq release apply train-42 --env production
```

`--release-set` registers a staged version and adds or replaces the module's item in the open release with that name, creating the release if needed. The build plugin and CI templates get a `releaseSet` input.

### Canary releases (REL-10)

Canary assignment is currently per module. A release canary assigns one cohort per user (hashing user key and release id) and serves the canary variant of every listed module to that cohort. Health gates (STG-02) evaluate the release's modules together. This is the last slice.

## Delivery slices

1. `staged` status, `Release` model, create, validate, apply and rollback via API and CLI.
2. Approvals, scheduling, `--release-set` from pipelines, webhooks, dashboard view.
3. Promotion of a release across environments; release canaries.

## Open questions

- Should a release be allowed to span host apps (one atomic change across two manifests)? Not atomic for hosts, which load each manifest separately. Proposed: no; use one release per host app.
- Should `release apply` require every item's bundle to be validated (VAL-02) even where validation is off? Proposed: yes for releases, since the purpose is safety.

## Breaking Changes

None. Releases are additive; single-module deploys are unchanged.

---

## Change History

### 2026-12-19 — Design proposal

**Type:** docs  
**PR / Branch:** fix/findings-phase-4  
**Refs:** VER-03, APR-04, DEP-02, STG-02; enterprise-shop evaluation G5

#### What changed

- Proposed staged versions, the `Release` model, atomic apply and rollback, one approval per release, pipeline-built releases and release canaries.

#### Why

Modules that must change together can be seen half-changed by hosts, and need separate approvals and rollbacks.

#### Testing

Docs only.
