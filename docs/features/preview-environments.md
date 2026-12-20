# Feature: Preview Environments Based on Production

> **Requirement IDs:** `PRV-01` – `PRV-09` (proposed)  
> **Status:** `planned`  
> **Phase:** Phase 10

A pull request's preview environment that serves production's modules plus the ones the pull request changed, without CI copying anything.

---

## Overview

Preview environments exist: a deploy with `ephemeral: { ttlHours }` creates the environment on first use, extends its expiry on later deploys, deletes it when it expires, and returns `previewUrl` from the host app's template. But **a preview starts empty** (G9, s18). Only the module that triggered it is in `pr-123`; the other four are missing, so the preview host renders a broken page. Each team writes CI glue to copy every other module into the preview, and that copy goes stale as soon as production changes.

The fix is for a preview to **inherit** from a base environment: its manifest is the base's modules, with the preview's own deploys taking precedence.

**Who it serves:** every module team that reviews changes in pull requests.

## Requirements

| ID       | Requirement                                                                                                                                        | Status     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `PRV-01` | An environment MAY inherit from another environment of the same host app (`inheritsFrom`).                                                         | 📋 Planned |
| `PRV-02` | An inheriting environment's manifest is the base's stable modules (kill switches included), with its own active modules replacing same-named ones. | 📋 Planned |
| `PRV-03` | A deploy with `ephemeral` MAY name the base (`ephemeral.base`); a host app MAY set a default preview base (e.g. `production`).                     | 📋 Planned |
| `PRV-04` | A change to a base environment refreshes the caches and published copies of the environments inheriting from it.                                   | 📋 Planned |
| `PRV-05` | A preview MAY instead **snapshot** the base at creation (`ephemeral.snapshot: true`), for reproducible test runs.                                  | 📋 Planned |
| `PRV-06` | Base freezes and approval policies don't apply to previews; previews never inherit a canary.                                                       | 📋 Planned |
| `PRV-07` | The dashboard shows, per preview, which modules are its own and which are inherited, and the diff against the base.                                | 📋 Planned |
| `PRV-08` | The CLI, build plugin and CI templates accept a preview base.                                                                                      | 📋 Planned |
| `PRV-09` | Inheritance is one level deep: a base can't itself inherit.                                                                                        | 📋 Planned |

## Architecture Notes

### Overlay, not copy

Two models were considered:

- **Copy at creation**: insert the base's active versions as rows in the preview (like a promotion). Simple, but the preview drifts from production immediately, doubles version rows, and every base deploy needs another copy.
- **Overlay at read time** (proposed): the preview stores only its own versions. `buildManifest` merges the base's modules underneath. It's always current, adds no rows, and GC doesn't change.

`snapshot: true` (PRV-05) is the copy model, offered for test runs that must not change under them.

### Data model

`Environment.inheritsFromId String?`: a self-relation restricted to the same host app, with `onDelete: SetNull` and an index for the reverse lookup. Only `ephemeral` environments may set it in the first slice. The check "the base doesn't inherit" (PRV-09) runs at write time.

### Manifest build

`buildManifest(tx, target)`:

1. Build the base's **stable** module list (no cohort: previews don't follow canaries) with its kill switches and org-shared or bound modules.
2. Build the preview's own active modules.
3. Merge by module name; the preview wins. Inherited entries carry `inherited: true` in the manifest, so tools and the dashboard can tell.

The ETag covers the merged result, so a base change gives the preview a new ETag.

### Keeping previews current (PRV-04)

After a base mutation commits, `afterCommit` rebuilds every environment with `inheritsFromId = base.id`. Each gets its own snapshot, linked to the base's audit event (`ManifestMutations.rebuild`, as org sharing does), plus cache refresh and publish. The workspace's preview quota bounds the number of previews per base (plan limits already cap environments). More than a threshold (e.g. 20) are queued.

### API and tooling

```json
POST /api/workspaces/:ws/modules/checkout/deploy
{ "environment": "pr-123", "version": "pr-123.4", "url": "…", "integrity": "…",
  "ephemeral": { "ttlHours": 72, "base": "production" } }
```

`HostApp.previewBase String?` sets the default. The CLI gets `--preview-base`, the GitHub Action and GitLab component a `preview-base` input. `harmoniq.yaml` gets `hostApps[].previewBase`.

### Isolation

Previews inherit modules, not policies. The base's freeze, approval policy and canary don't apply (PRV-06). Health reported from a preview is stored against the preview environment, so production health stays clean.

## Delivery slices

1. `inheritsFrom` on ephemeral environments, overlay in `buildManifest`, refresh on base changes, CLI and CI inputs.
2. Snapshot previews, dashboard inherited/own view and diff, `previewBase` default.

## Open questions

- Should a non-ephemeral environment (e.g. `qa`) be allowed to inherit from `staging`? Useful, but it changes what "the active version" means for long-lived environments. Proposed: allow it after slice 1 proves the model.
- Should an inherited module that a base kill switch turns off stay off in the preview? Proposed: yes (safety); the preview can deploy its own version to override.

## Breaking Changes

None. Previews without a base behave as today.

---

## Change History

### 2026-12-19 — Design proposal

**Type:** docs  
**PR / Branch:** fix/findings-phase-4  
**Refs:** M2.6 (preview environments); enterprise-shop evaluation G9

#### What changed

- Proposed base-inheriting preview environments (overlay at manifest build), refresh on base changes, and optional snapshots.

#### Why

Previews start with only the module that created them, so every team writes CI glue to copy the rest, and the copies go stale.

#### Testing

Docs only.
