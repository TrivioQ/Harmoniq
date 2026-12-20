# docs/features

This directory contains **one Markdown file per product feature**. Each file serves as the single source of truth for that feature: its requirements, architecture notes, and full change history.

## Why feature docs instead of date-stamped changelogs?

| Date-stamped `docs/changelog/`        | Feature-based `docs/features/`                          |
| ------------------------------------- | ------------------------------------------------------- |
| "What changed on 2026-09-13?"         | "What is enterprise governance and how has it evolved?" |
| Context scattered across many files   | Single file per feature — easy to read and update       |
| AI agents must piece together history | One file gives complete context                         |
| Grows indefinitely                    | Files grow in-place; history is inside each file        |

**Release versioning and semver** are handled by [Changesets](../../.changeset/) — that is separate from this directory.

## Structure of each feature file

```
# Feature: <Name>
> Requirement IDs, Status, Phase

## Overview          — what problem it solves, who it's for
## Requirements      — table of requirement IDs with status
## Architecture Notes — design decisions, data model, API contracts
## Breaking Changes  — YES/NO + migration path
## Change History    — dated sections, newest first
  ### YYYY-MM-DD — <short description>
  **Type / PR / Refs**
  #### What changed
  #### Why
  #### Testing
```

## When to create a new feature file

- A **new top-level capability** is being designed or implemented → create `docs/features/<slug>.md`
- Use `_template.md` as the starting point

## When to update an existing feature file

- Iterating on, fixing, or extending an existing feature → append a new dated section to **Change History** (newest at the top)

## Files

| File                                                                  | Description                                                                                    | Status             |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------ |
| [Enterprise Governance](./enterprise-governance.md)                   | Org-level controls, SSO mappings, audit logs, approval policies                                | Active             |
| [Authentication](./authentication.md)                                 | Sign-in (GitHub, dev, email, OIDC, SAML), sessions, API keys, instance admin                   | Implemented        |
| [Manifest Delivery](./manifest-delivery.md)                           | Published manifests (CDN), import maps, Native Federation                                      | Implemented        |
| [Progressive Delivery](./progressive-delivery.md)                     | Canary releases, health, alerts, staged rollouts, targeting                                    | Implemented        |
| [Registry Core](./registry-core.md)                                   | Manifest generation, deploy routes, caching, and auth middleware                               | Active             |
| [Web Dashboard](./web-dashboard.md)                                   | Next.js Dashboard UI and OAuth flow                                                            | Active             |
| [SDK and CLI](./sdk-and-cli.md)                                       | `@harmoniq/client` SDK and `@harmoniq/cli` developer tooling                                   | Active             |
| [Garbage Collection & Webhooks](./gc-and-webhooks.md)                 | Background jobs, data retention, and event webhooks via `pg-boss`                              | Active             |
| [Hardening, Observability & Docs](./hardening-observability-docs.md)  | Security, OTel metrics, performance, and documentation                                         | Active             |
| [Workspace as Code](./gitops.md)                                      | `harmoniq.yaml` with `harmoniq plan`, `apply` and `import`                                     | Implemented        |
| [Instance Admin & BYOB Storage](./instance-admin-and-byob-storage.md) | Global system settings and tenant-provided storage (S3/GCS/Azure)                              | Implemented        |
| [Tenant Lifecycle & Administration](./tenant-administration.md)       | Tenant lifecycle, people and invitations, org policy, usage and quotas, tenant admin dashboard | Planned (Phase 9)  |
| [Shared Modules](./shared-modules.md)                                 | One module consumed by several host apps: follow, pin or range bindings                        | Planned (Phase 10) |
| [Release Sets](./release-sets.md)                                     | Atomic multi-module releases: one validation, approval, apply and rollback                     | Planned (Phase 10) |
| [Compatibility Contracts](./compatibility-contracts.md)               | Versioned host/remote and remote/remote contracts enforced at deploy                           | Planned (Phase 10) |
| [Signed and Private Manifests](./manifest-trust.md)                   | Ed25519 manifest signatures pinned in the SDK; token-protected environments                    | Planned (Phase 10) |
| [Resilient Host Apps](./resilient-hosts.md)                           | Build-time fallback manifest and a host starter with safe defaults                             | Planned (Phase 10) |
| [Preview Environments](./preview-environments.md)                     | Previews that inherit production's modules and override their own                              | Planned (Phase 10) |
| [Runtime Visibility](./runtime-visibility.md)                         | Fleet view of live versions; synthetic canary checks before traffic                            | Planned (Phase 10) |
| [`_template.md`](./_template.md)                                      | Template — copy to start a new feature doc                                                     | —                  |
