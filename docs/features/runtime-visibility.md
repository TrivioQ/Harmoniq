# Feature: Runtime Visibility — Fleet View and Synthetic Canaries

> **Requirement IDs:** `FLT-01` – `FLT-08`, `SYN-01` – `SYN-08` (proposed)  
> **Status:** `planned`  
> **Phase:** Phase 10

Two ways to know what really runs: a **fleet view** of the module versions live browser sessions are running, and a **synthetic canary** that loads a new version in a headless browser before real users get it.

---

## Overview

The registry knows what it _serves_, and from health samples how loads went. It doesn't know what _runs_ (G12): how many open tabs are still on yesterday's version after a rollback, how many sessions run from a persisted or bundled copy, or whether a kill switch has reached everyone. The "single view of what runs" pain point is only half answered.

On the canary side, staged rollouts and alert gates react to real users' failures. The first users of a broken canary are its test (good-to-have 6). A headless load of the canary before any traffic would catch the obvious failures (the unparseable bundle and mount crash of s7) with no user involved.

**Who it serves:** release managers and on-call engineers ("has the rollback landed?"), and platform teams running staged rollouts.

## Requirements — Fleet view

| ID       | Requirement                                                                                                                                                                      | Status     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `FLT-01` | With `reportPresence` on, the SDK sends a presence beacon when it applies a manifest and at most once per 5-minute bucket after that: ETag, source, variant and module versions. | 📋 Planned |
| `FLT-02` | Presence carries no user id or session id to the registry; the client uses a per-tab random value only to send once per bucket.                                                  | 📋 Planned |
| `FLT-03` | The registry aggregates presence into counts per environment, 5-minute bucket, module, version, variant and source; no per-session rows.                                         | 📋 Planned |
| `FLT-04` | A fleet API and dashboard view show, for an environment, live sessions per module version and per manifest ETag over a window (default 15 minutes).                              | 📋 Planned |
| `FLT-05` | After a rollback or kill switch, the module page shows how many sessions still run the replaced or disabled version.                                                             | 📋 Planned |
| `FLT-06` | GC does not delete the bundle of a version seen in presence within 24 hours.                                                                                                     | 📋 Planned |
| `FLT-07` | Presence ingest is rate limited per workspace by plan, like health ingest, and is sampled (`sampleRate`).                                                                        | 📋 Planned |
| `FLT-08` | Aggregates are kept 7 days (5-minute buckets) and 90 days (hourly).                                                                                                              | 📋 Planned |

## Requirements — Synthetic canary

| ID       | Requirement                                                                                                                                                 | Status     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `SYN-01` | A host app environment MAY configure a synthetic check: a page URL, a readiness condition (selector or SDK event), a timeout and allowed console errors.    | 📋 Planned |
| `SYN-02` | Before a canary gets traffic, and before each staged band advances (STG-02), the registry runs the check with the canary variant forced.                    | 📋 Planned |
| `SYN-03` | The canary variant is forced with a short-lived signed variant token, scoped to the environment and canary version, accepted only by the manifest endpoint. | 📋 Planned |
| `SYN-04` | A failed check holds the canary at 0% (or at its band) and alerts; `required: false` only reports.                                                          | 📋 Planned |
| `SYN-05` | Checks run in a separate runner service (headless Chromium) that pulls jobs from the queue; without a runner, checks are skipped and the gate says so.      | 📋 Planned |
| `SYN-06` | A run records status, duration, console and page errors, failed module loads, and optionally a screenshot in the workspace's storage.                       | 📋 Planned |
| `SYN-07` | Health samples from synthetic runs are tagged and excluded from real-user health statistics.                                                                | 📋 Planned |
| `SYN-08` | The runner's network access follows the operator's outbound allow-list (G1); check URLs are validated like webhook URLs.                                    | 📋 Planned |

## Architecture Notes — Fleet view

### Signal

The SDK already batches health reports to `/api/health/:ws/:host/:env` as `text/plain` (beacon-safe, no preflight). Presence uses a sibling endpoint, `POST /api/presence/:ws/:host/:env`, with the same transport, sampling and opt-in (`reportPresence: true | { sampleRate }`):

```json
{
  "etag": "sha256-…",
  "source": "network",
  "variant": "stable",
  "modules": { "header": "1.1.0", "cart": "2.0.0" },
  "client": "harmoniq-js/1.2.0"
}
```

Sending once per bucket per tab means the count of beacons in a bucket approximates live sessions, with no identifiers stored (FLT-02).

### Aggregation

Writes must stay cheap at scale. Each replica keeps increments in memory and flushes every 10 seconds with one upsert batch:

```prisma
model PresenceBucket {
  workspaceId   String
  environmentId String
  bucket        DateTime // 5-minute boundary
  moduleName    String   // "*" row: per-ETag counts
  version       String   // or the ETag on "*" rows
  variant       String
  source        String   // network | persisted | fallback
  count         Int
  @@id([environmentId, bucket, moduleName, version, variant, source])
  @@index([workspaceId])
}
```

A rollup job folds 5-minute buckets older than 7 days into hourly rows (FLT-08), as the health rollup job does.

### Uses

- **Rollback and kill-switch confirmation** (FLT-05): "after the rollback at 14:02, sessions on checkout 1.3.0: 412 → 37 → 3".
- **Stale clients**: the share of sessions on `persisted` or `fallback` sources, combined with the fallback age from RES-04.
- **Safe GC** (FLT-06): a version still seen keeps its bundle, so open tabs that lazy-load chunks don't 404.

## Architecture Notes — Synthetic canary

### Runner

A new deployable, `@harmoniq/synthetic-runner`: a Node service with Playwright and Chromium, deployed by the operator (Docker image, Helm subchart). It is kept out of the registry process because browsers are heavy and need sandboxing. It connects to the same database and pulls `synthetic.run` jobs from pg-boss, so it needs no inbound network.

Per job:

1. The job carries a **variant token** minted by the registry: an HMAC over (environment, canary version id, expiry ≤ 10 minutes) with the instance key.
2. Open the check URL with the SDK told to send `X-Harmoniq-Variant-Token`. The registry's manifest endpoint then returns the canary variant for this request, whatever the traffic percentage, so this works at 0% ("dark canary").
3. Wait for readiness (a selector, or the SDK's `manifestUpdate` plus every slot mounted), collect console errors, page errors, failed requests and health beacons, take a screenshot on failure, and post the result.

### Gate integration

`advanceRollout` (STG-02) and canary start check for a passing synthetic run for that version within the last N minutes. If there isn't one, they enqueue a run and wait (the band timer already runs every minute, so a run fits in the existing cadence). A failed run with `required: true` holds the canary, audits `canary.synthetic_failed` and fires the webhook. Release canaries (REL-10) run one check for the set.

### Security

- The variant token only changes which variant the manifest endpoint returns. It grants no write access and expires in minutes.
- Check URLs are validated with `checkPublicUrl` plus the allow-list (Phase 3, G1). The runner uses the same guarded fetch for its own requests where it can, and runs Chromium with the network restricted to the host page's origins and module origins.
- Synthetic health beacons carry `client: "harmoniq-synthetic"` and are excluded from statistics (SYN-07).

## Delivery slices

1. Fleet: SDK presence beacon, ingest and aggregation, fleet API and module-page view.
2. Fleet: GC protection, hourly rollups, rollback and kill-switch confirmation in the dashboard.
3. Synthetic: variant tokens, runner service and image, check configuration, recorded runs.
4. Synthetic: gate integration for canary start and staged bands; release canaries.

## Open questions

- Fleet counts per bucket count tabs, not users; a user with three tabs counts three times. Proposed: document it, since tabs are what run code.
- Should synthetic checks support scripted journeys (log in, add to cart)? Proposed: a later slice, with scripts stored as versioned files in the workspace bucket, never inline in the API.

## Breaking Changes

None. Both features are opt-in.

---

## Change History

### 2026-12-19 — Design proposal

**Type:** docs  
**PR / Branch:** fix/findings-phase-4  
**Refs:** HLT-01, HLT-04, STG-02, GC-03; enterprise-shop evaluation G12, good-to-have 6

#### What changed

- Proposed an identifier-free presence beacon aggregated into a fleet view of live versions, and a headless synthetic check run by a separate runner before canary traffic and band advances.

#### Why

The registry knows what it serves but not what runs, and a broken canary's first testers are real users.

#### Testing

Docs only.
