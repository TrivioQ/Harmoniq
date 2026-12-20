# Feature: Resilient Host Apps

> **Requirement IDs:** `RES-01` – `RES-08` (proposed)  
> **Status:** `planned`  
> **Phase:** Phase 10

Host apps that still render for a first-time visitor during a registry and CDN outage, and a starting point for new hosts that has error containment, health reporting and safe defaults built in.

---

## Overview

Delivery resilience held in the evaluation (s15): with the registry down, hosts used the CDN copy; with both down, returning visitors used the `localStorage` copy. A **first-time visitor during a double outage gets an empty shell** (G4) unless the host bundles a `fallbackManifest`, and nothing helps with that:

- `harmoniq manifest pull --out …` exists (CLI), but nothing runs it as part of a host build, checks the result, or warns when it's old.
- The example's host hand-writes what every host needs: an error boundary per remote, render-error reporting, fallback wiring, health reporting, overrides gated to development (G3 and G8 in Phase 3 added the SDK pieces). Every team rebuilds this, and gets some of it wrong.

**Who it serves:** host (shell) teams, and platform teams that want every host to be built the same safe way.

## Requirements

| ID       | Requirement                                                                                                                                                                                                             | Status     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `RES-01` | A host build MAY embed the current manifest of an environment as `fallbackManifest`, through a bundler plugin (Vite, webpack, Rollup, esbuild, Rspack).                                                                 | 📋 Planned |
| `RES-02` | The embedded manifest is validated (schema, and signature when MTR is on) and the build fails, or warns per option, when it can't be fetched.                                                                           | 📋 Planned |
| `RES-03` | The embedded manifest is the **stable** variant, with kill switches as of build time; the SDK uses it only when every source and the persisted copy fail.                                                               | 📋 Planned |
| `RES-04` | The SDK reports when it serves the bundled fallback, with its age, as health metadata and a `manifestStale` event (exists).                                                                                             | 📋 Planned |
| `RES-05` | The registry warns (dashboard and `doctor`) when a host's bundled fallback is older than a threshold, using the age reported by RES-04.                                                                                 | 📋 Planned |
| `RES-06` | A host starter (`pnpm create harmoniq-host`) generates a React or Vue host with provider, error boundaries, render-error reporting, the fallback plugin, health reporting, overrides limited to dev origins, and a CSP. | 📋 Planned |
| `RES-07` | The starter's generated host is tested end to end in CI against a local registry (load, kill switch, rollback, registry down, both down).                                                                               | 📋 Planned |
| `RES-08` | The docs describe a resilience checklist that `doctor` can verify for a host URL (fallback present, CSP covers module origins, sources configured).                                                                     | 📋 Planned |

## Architecture Notes

### Fallback manifest at build time

`@harmoniq/build-plugin` is used by **remotes** today (computes integrity, registers deploys). It gets a host mode:

```ts
// vite.config.ts of a host
import { harmoniqHost } from '@harmoniq/build-plugin/host';
export default {
  plugins: [
    harmoniqHost({
      workspace: 'acme',
      hostApp: 'storefront',
      environment: 'production',
      // virtual module: import fallback from 'virtual:harmoniq-fallback'
      onUnavailable: 'warn', // or 'fail' for release builds
      maxAgeDays: 14, // warn when the build serves something older (CI cache)
    }),
  ],
};
```

- It fetches the stable manifest (the same request as `harmoniq manifest pull`, without a user key so no canary), validates it against `ManifestSchema`, verifies its signature when `verify` keys are given (MTR), and exposes it as a virtual module the host passes to `new HarmoniqClient({ fallbackManifest })`.
- Bundle URLs in the fallback must still resolve during an outage. The plugin warns when module URLs are on the registry's own origin (`/static`): those vanish with the registry. Production bundles belong on a CDN.

How fresh can a fallback be? It is as fresh as the last host build. That's acceptable: it only serves first visits during a double outage, and any working set beats an empty shell. Kill switches as of build time are kept. A module switched off after the build can come back in fallback mode. The docs say so, and RES-05 makes the age visible.

### Reporting fallback use (RES-04/05)

When the client applies the fallback, health reports carry `source: fallback` and `fallbackGeneratedAt`. They're stored on the next health event as `clientMeta`, or with the presence beacon if the fleet view (FLT) ships first. The dashboard shows "N sessions served from a bundled manifest X days old". `doctor --url <host page>` reads the generated-at time from the page's bundle, when it's exposed, as a best-effort check.

### Host starter (RES-06/07)

`create-harmoniq-host` (a new package under `packages/`) with templates:

- **react**: `HarmoniqProvider`, one `RemoteErrorBoundary` per slot with a fallback UI, `reportHealth` with sampling, `harmoniqHost` plugin, `allowOverrides: import.meta.env.DEV ? { origins: ['http://localhost:5173'] } : false`, a CSP meta tag listing the registry and CDN origins, telemetry tags wired to the error tracker of choice (Sentry and Datadog adapters exist).
- **vue**: the same with `createHarmoniq` and `useRenderErrorReporting`.

The enterprise-shop example becomes the template's acceptance test (RES-07). Its scenarios s3, s6, s7 and s15 run against a freshly generated host in CI.

## Delivery slices

1. `harmoniqHost` build plugin with validation and the virtual module; docs.
2. Fallback-age reporting and dashboard and `doctor` warnings.
3. `create-harmoniq-host` React and Vue templates with CI end-to-end tests.

## Open questions

- Should the plugin also precache module bundles (a service worker) so a returning visitor works with the CDN down? Out of scope here: hosts own their service workers. The docs will show how to precache the URLs in the fallback.
- Angular starter: demand-driven; the Angular service (ADP-03) already supports the pieces.

## Breaking Changes

None.

---

## Change History

### 2026-12-19 — Design proposal

**Type:** docs  
**PR / Branch:** fix/findings-phase-4  
**Refs:** SYS-03, HLT-01, ADP-02, ADP-04; enterprise-shop evaluation G4, good-to-have 8

#### What changed

- Proposed a host-mode build plugin that embeds a validated fallback manifest, fallback-age reporting, and a host starter with safe defaults.

#### Why

First-time visitors during a registry and CDN outage see an empty shell, and every host team hand-writes the same containment and reporting code.

#### Testing

Docs only.
