# Feature: Compatibility Contracts

> **Requirement IDs:** `CMP-01` – `CMP-09` (proposed)  
> **Status:** `planned`  
> **Phase:** Phase 10

Named, versioned interfaces between the host shell and its remotes, and between remotes, declared at deploy time and enforced by the same gate that checks shared dependencies today.

---

## Overview

The dependency gate (DEP-02/03, `services/dependencyGate.ts`) catches two kinds of breakage: shared npm ranges that conflict with the host's `sharedDependencies` or other modules (s10: `react ^19` against host `^18`), and `exposes` a new version drops. It can't express the breakage the evaluation (G6) calls the main cause of cross-team incidents:

- a remote that needs host shell features ("needs shell ≥ 3": a router API, an auth context, a design-system version provided at runtime);
- a remote that calls another remote's API ("checkout needs the cart API v2");
- events between remotes (`cart:item-added` payload changes). In the example, the event bus between MFEs is entirely unmanaged.

Contracts make these explicit as **named, semver-versioned interfaces**. They are labels with versions, not code types, so they work for any framework and build tool.

**Who it serves:** shell and remote teams that integrate at runtime, and release managers who need to know a deploy won't break a neighbour.

## Requirements

| ID       | Requirement                                                                                                                                                             | Status     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `CMP-01` | A module version MAY declare `provides` (contract name → version) and `requires` (contract name → semver range).                                                        | 📋 Planned |
| `CMP-02` | A host app MAY declare `provides` for the shell (e.g. `shell: 3.2.0`, `router: 1.4.0`), set through the API, `harmoniq.yaml` or a host build report.                    | 📋 Planned |
| `CMP-03` | Entering an environment (deploy, promote, rollback, release, binding), a version's `requires` must be satisfied by the host's and the other active modules' `provides`. | 📋 Planned |
| `CMP-04` | A version MUST NOT drop or major-bump a contract that an active module requires, unless forced.                                                                         | 📋 Planned |
| `CMP-05` | Violations block like dependency conflicts (`force` deploys anyway, audited); dry runs report them.                                                                     | 📋 Planned |
| `CMP-06` | The manifest carries each module's `provides` and `requires`, so the SDK can check them at runtime against the host's own contract versions.                            | 📋 Planned |
| `CMP-07` | The SDK refuses to load a module whose `requires` the host can't satisfy (option), emits `contractMismatch` and records a failed health sample.                         | 📋 Planned |
| `CMP-08` | The dashboard shows a compatibility matrix per environment: who provides and who requires each contract, and at which versions.                                         | 📋 Planned |
| `CMP-09` | A contract version MAY link a schema (JSON Schema for events and payloads, a `.d.ts` URL) for documentation and code generation.                                        | 📋 Planned |

## Architecture Notes

### Declaring contracts

In the remote's `package.json` (read by `@harmoniq/build-plugin` and the CLI, like `dependencies` today):

```json
{
  "harmoniq": {
    "provides": { "cart-api": "2.3.0", "event:cart:item-added": "1.1.0" },
    "requires": { "shell": ">=3 <4", "auth-context": "^1.2.0" }
  }
}
```

The deploy request gets `contracts: { provides, requires }`, stored as `ModuleVersion.contracts Json?` and copied by promotion and staged releases.

Host apps get `HostApp.contracts Json?` (`provides` only). A host build reports it with `harmoniq host contracts --set shell=3.2.0`, or it is declared in `harmoniq.yaml`. A host deploy that lowers a contract another active module requires is checked the same way (CMP-04 from the host side).

### The gate

`checkGate` already builds a per-environment matrix of active modules. Contracts add a second matrix:

1. **Provided set** after the change: host `provides` + every active module's `provides` (the changed module replaced by its new version).
2. **Requires check**: every active module's `requires` (including the new one) must be satisfied by the provided set, using a semver range check (the core package already parses ranges for dependency conflicts).
3. **Result**: `contractViolations: [{ module, requires, range, providedBy, provided | null }]`, `blocking` when non-empty, alongside `dependencyConflicts` and `removedExposes`. `enforceGate` and `force` behave as today, and the audit records the violations as it records dependency conflicts.

Release sets (REL-03) evaluate the final set, so a provider and its consumer can move together across a major version. Bindings (SHR-06) run the gate per consumer environment.

### Runtime check (CMP-06/07)

The manifest module schema gains optional `provides` and `requires`. The SDK takes `hostContracts: { shell: '3.2.0' }`. With `enforceContracts: true`, `loadModule` refuses a module whose `requires` aren't met by the host's contracts plus the manifest's other modules' `provides`. It throws `ContractError`, emits `contractMismatch` and records a failed sample. The registry gate prevents this for manifests it builds; the runtime check covers host builds the registry doesn't know about (a host built against an old shell still running in open tabs).

### Events between remotes

Event contracts are contracts named `event:<name>`. Slice 3 adds a small typed bus helper in `@harmoniq/client` (`bus.emit(name, payload)` and `bus.on(name, handler)`) that validates payloads against the linked JSON Schema in development builds. The registry only stores and checks versions; it never sees events.

## Delivery slices

1. Module and host `provides`/`requires`, gate and dry-run reporting, audit, docs.
2. Manifest fields, SDK runtime check, dashboard compatibility matrix.
3. Schemas per contract version, typed event-bus helper, code generation.

## Open questions

- Should contracts be namespaced per organization so shared modules (SHR) and their consumers agree on names? Proposed: names are free text; documentation and the matrix make collisions visible.
- Pre-release contract versions (`3.0.0-beta`): satisfied only by explicit ranges, as in npm.

## Breaking Changes

None. Versions without contracts are never blocked by this gate.

---

## Change History

### 2026-12-19 — Design proposal

**Type:** docs  
**PR / Branch:** fix/findings-phase-4  
**Refs:** DEP-02, DEP-03; enterprise-shop evaluation G6

#### What changed

- Proposed `provides`/`requires` contracts for modules and host apps, enforced by the deploy gate and optionally at runtime by the SDK.

#### Why

Shared npm ranges and `exposes` don't capture host-shell and remote-to-remote API breakage, the main source of cross-team incidents.

#### Testing

Docs only.
