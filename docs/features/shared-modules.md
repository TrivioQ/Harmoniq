# Feature: Shared Modules Across Host Apps

> **Requirement IDs:** `SHR-01` – `SHR-12` (proposed)  
> **Status:** `planned`  
> **Phase:** Phase 10

One micro frontend (a header, footer or navigation) used by several host apps, released once and consumed under each consumer's own policy: follow the latest, pin a version or range, or opt out.

---

## Overview

The shared header is the most common micro frontend, and Harmoniq has no model for it. The enterprise-shop evaluation (G2, B6, scenarios s17 and s20) found:

- **Within a workspace**, a module belongs to one host app. Using `header` in `storefront` and `admin-console` takes two modules with separate histories, deploys and rollbacks. Until Phase 1's `hostApp/slug` addressing (B6), the duplicate slug also broke slug-addressed CLI and CI calls.
- **Across an organization**, `orgShared` (ORG-10/11) injects the owner's active stable version into the same-named environment of every sibling workspace. Consumers can't opt in or out, pin a version, choose host apps, or map environments, and a consumer's freeze or dependency gate doesn't stop the change.

What large organizations ask for is "release once, update everywhere" _and_ "consumers choose when". Both need an explicit link between the module that publishes and each host app that consumes it.

**Who it serves:** platform teams that own shared chrome; product teams that consume it and want control over when it changes.

## Requirements

| ID       | Requirement                                                                                                                                                                | Status     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `SHR-01` | A module MAY be consumed by host apps other than its own, in the same workspace or (when shared) in other workspaces of the organization.                                  | 📋 Planned |
| `SHR-02` | Each consumption is an explicit **binding** from a consumer host app to a source module, created by the consumer (opt-in).                                                 | 📋 Planned |
| `SHR-03` | A binding has a policy: `follow` (the source environment's active version), `pin` (one version) or `range` (highest source version in a semver range).                     | 📋 Planned |
| `SHR-04` | A binding maps consumer environments to source environments (default: same name).                                                                                          | 📋 Planned |
| `SHR-05` | A source kill switch applies to every consumer; a consumer MAY also switch a bound module off locally.                                                                     | 📋 Planned |
| `SHR-06` | A source deploy runs the dependency gate (DEP-02) against every `follow` consumer environment; an incompatible consumer is **held** or **blocks** the deploy, per binding. | 📋 Planned |
| `SHR-07` | A frozen consumer environment keeps its current version of a followed module until it is unfrozen (held, audited).                                                         | 📋 Planned |
| `SHR-08` | Consumer manifest changes caused by a source change go through the mutation pipeline as `system`, with a snapshot linked to the source's audit event.                      | 📋 Planned |
| `SHR-09` | GC never deletes a version that a `pin` binding or a held consumer uses.                                                                                                   | 📋 Planned |
| `SHR-10` | Health from a consumer host is recorded against the source module and the consumer environment, so each consumer sees its own health.                                      | 📋 Planned |
| `SHR-11` | Implicit org sharing (ORG-11) is migrated to `follow` bindings for every environment that receives it today, and later deprecated.                                         | 📋 Planned |
| `SHR-12` | Bindings are manageable from the API, CLI, dashboard and `harmoniq.yaml`.                                                                                                  | 📋 Planned |

## Architecture Notes

### Data model

A new tenant-scoped table, owned by the **consumer** workspace (RLS on its `workspaceId`):

```prisma
model ModuleBinding {
  id                String   @id @default(cuid())
  workspaceId       String   // consumer workspace (RLS key)
  hostAppId         String   // consumer host app
  sourceModuleId    String   // RemoteModule, possibly in another workspace of the org
  name              String   // name in the consumer's manifest (default: source slug)
  policy            String   // follow | pin | range
  pinnedVersion     String?  // version label (pin)
  range             String?  // semver range (range)
  environmentMap    Json?    // { "<consumer env>": "<source env>" }; default same name
  onIncompatible    String   @default("hold") // hold | block
  heldVersionId     String?  // version served while held (gate or freeze)
  implicit          Boolean  @default(false)  // created by the ORG-11 migration
  createdBy         String
  createdAt         DateTime @default(now())
  @@unique([hostAppId, name])
  @@index([workspaceId])
  @@index([sourceModuleId])
}
```

Reading a source module in another workspace already works in the organization scope (`withOrg`, MT-08). Resolution reuses `OrgSharedModules.sharedIn`, generalized from "every org-shared module" to "the modules this host app is bound to".

### Resolution at manifest build

`buildManifest` gets the bound modules for (host app, environment) and resolves each:

- **follow**: the active stable version of the source in the mapped source environment. Canaries are not followed in the first slice: the consumer's users aren't in the source's cohort.
- **pin**: the source version with that label in the mapped environment (labels are now unique per module and environment, B5). A pinned version that GC would remove is protected (SHR-09).
- **range**: the highest version matching the range among source versions that were active in the mapped environment (`activatedAt` set, `rolledBackAt` null). Non-semver labels can't be ranged; the API refuses `range` for them.
- **held**: `heldVersionId` wins until the hold is released.

The consumer's own module of the same name wins over a binding, as ORG-11 does today. Manifest entries carry `source: { workspace, hostApp, module, policy }`. `shared` and `ownerWorkspace` stay for compatibility.

### Propagation

A source mutation (deploy, rollback, promote, kill switch) already calls `orgShared.fanOut` after commit. That becomes "rebuild every consumer environment bound to this module", each through `ManifestMutations.rebuild()` under that environment's lock (B1), linked to the source's audit event. For each `follow` consumer:

1. Run `checkGate` with the new version against the consumer environment: the host's `sharedDependencies`, the other active modules, and (later) contracts (CMP).
2. If incompatible: `onIncompatible: block` refuses the source deploy (409, listing consumers) unless forced; `hold` keeps the consumer on its current version (`heldVersionId`), audits `binding.held` and fires `binding.held`.
3. If the consumer environment is frozen: hold until unfreeze. The unfreeze path releases holds and rebuilds.

Fan-out is bounded by the number of bindings on a module. A large fan-out is queued (`manifest.publish`-style job per consumer environment), not done inline.

### API sketch

```
POST   /api/workspaces/:ws/host-apps/:host/bindings        { source: "<ws>/<host>/<module>" | moduleId, name?, policy, pinnedVersion?, range?, environmentMap?, onIncompatible? }
PATCH  /api/workspaces/:ws/host-apps/:host/bindings/:name  { policy?, pinnedVersion?, range? }   # "rollback" for a consumer = pin
DELETE /api/workspaces/:ws/host-apps/:host/bindings/:name                                       # opt out
GET    /api/workspaces/:ws/modules/:moduleRef/consumers                                         # source side: who consumes, at which version, held or not
```

The source must be in the same workspace or have `orgShared: true`. Consumers can't deploy, roll back or canary the source.

CLI: `harmoniq bind --host admin-console --source storefront/header --follow`, `harmoniq bind pin header 2.3.0`. `harmoniq.yaml` gets `hostApps[].bindings`.

### Health and observability

Consumer hosts report the bound module by its consumer name. The ingest path maps it to the source module, so `ModuleHealthEvent.remoteModuleId` is the source and `environmentId` is the consumer environment. Alerts on the source can filter by consumer. The source's module page lists consumers with their effective version and hold state.

### Migration from implicit org sharing (SHR-11)

1. Migration: for every org-shared module and every sibling workspace environment that receives it today, create a `follow` binding with `implicit: true` on each of that workspace's host apps that has the environment. Manifests stay identical.
2. Deprecation window: new sibling workspaces and environments stop receiving shared modules automatically (they bind explicitly). The dashboard flags implicit bindings.
3. Remove the implicit path in the next major.

## Delivery slices

1. **Same-workspace bindings** (`follow`, `pin`): the common case and the clean answer to duplicated modules.
2. **Org bindings with opt-in**, `range`, holds on gate and freeze, consumers view.
3. **ORG-11 migration and deprecation**; `harmoniq.yaml` support; Terraform `harmoniq_module_binding`.

## Open questions

- Should a consumer be able to follow the source's **canary**, assigning its own cohort? (Proposed: no in slice 1; revisit with release sets.)
- Quotas: does a binding count as a module for `modules` limits? (Proposed: no; it doesn't store versions.)
- Approval policies: should a consumer environment with approvals require approval for followed changes? (Proposed: a binding option `requireApproval`, default off; the consumer chose `follow`.)

## Breaking Changes

Slices 1–2: none (opt-in). Slice 3: implicit org sharing stops for **new** environments after the deprecation window, and is removed in a major release. Existing consumers keep identical manifests through the migrated bindings.

---

## Change History

### 2026-12-19 — Design proposal

**Type:** docs  
**PR / Branch:** fix/findings-phase-4  
**Refs:** ORG-10, ORG-11, DEP-02; enterprise-shop evaluation G2, B6

#### What changed

- Proposed module bindings (follow, pin, range), propagation with holds, health attribution and the migration from implicit org sharing.

#### Why

The evaluation found no way to release a shared module once and let each host app choose when it changes, and that org sharing injects modules into every sibling environment with no opt-in.

#### Testing

Docs only.
