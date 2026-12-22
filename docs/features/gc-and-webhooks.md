# Feature: Garbage Collection & Webhooks

## Overview

This feature introduces background processing and data lifecycle management into the Harmoniq Registry utilizing `pg-boss`. It provides automated Garbage Collection (GC) for stale module versions and health events, and implements a robust, retry-capable webhook delivery system for workspace events like deployments.

## Requirements

| ID     | Requirement                                                 | Status    |
| ------ | ----------------------------------------------------------- | --------- |
| GC-01  | Soft delete module versions older than configured retention | Completed |
| GC-02  | Hard delete soft-deleted records and orphan objects         | Completed |
| GC-03  | Purge transient health events                               | Completed |
| WHK-01 | Secure webhook payload signing via HMAC SHA-256             | Completed |
| WHK-03 | Configurable delivery retries                               | Completed |
| WHK-06 | Exponential backoff up to a ceiling limit                   | Completed |
| WHK-07 | Dead-letter queue for exhausted webhook deliveries          | Completed |
| WHK-09 | API endpoint to manually re-enqueue dead letters            | Completed |
| ALT-05 | Periodic alert evaluation job                               | Stubbed   |
| STG-02 | Staged rollout progression job                              | Stubbed   |
| STG-04 | Automatic rollback job                                      | Stubbed   |

## Architecture Notes

- We selected `pg-boss` as the job queue since it uses Postgres natively, removing the operational burden of maintaining a separate Redis cluster just for queues, keeping the initial deployment footprint small.
- `pg-boss` schema is automatically initialized when the Registry boots up if connected to the primary `DATABASE_URL`.
- Webhook delivery utilizes `pg-boss` native delayed retries (via `startAfter`) for exponential backoff instead of failing the job internally, allowing for precise control and dead-letter tracking in our own schema.

## Breaking Changes

None.

## Change History

### 2026-12-20 — Timestamped delivery signatures (L-2) and session retention (L-8)

**Type:** security
**PR / Branch:** `fix/security-audit-2026-12`
**Refs:** WHK-05, TAD-10, L-2, L-8 (security audit 2026-12)

#### What changed

- Webhook, organization webhook and HTTPS audit sink deliveries carry three new headers:
  - `X-Harmoniq-Delivery`: stable across retries; for audit sinks, the sink and the batch;
  - `X-Harmoniq-Timestamp`: Unix seconds;
  - `X-Harmoniq-Signature-256`: `t=<timestamp>,v1=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>`.

  Receivers check the signature, refuse timestamps more than 5 minutes off, and skip delivery ids they already processed. `X-Harmoniq-Signature` (body only) is still sent, deprecated. `services/signing.ts` has `verifySignature`.

- `ops.retention` also purges expired email sign-in codes and ended sessions (see [hardening](./hardening-observability-docs.md)).

#### Why

A body-only signature let anyone who captured a delivery send it to the receiver again.

#### Testing

`signing.test.ts`, `jobs/webhooks.test.ts`, `auditStream.test.ts`, `operations.test.ts`.

### 2026-10-10 — GC keeps shared bundles; webhooks re-check addresses on connect

**Type:** bug fix, security
**PR / Branch:** feat/m4-enterprise
**Refs:** GC-04, GC-06, WHK-01

#### What changed

- `gc.hardDelete` only purges storage objects that no surviving version uses. A promotion copies the source version's `storagePath`, so purging the expired staging row deleted the bundle production was serving.
- Webhook delivery uses the guarded fetch from `services/outbound.ts`: every connection re-checks the resolved address, so an endpoint whose DNS changes to an internal address after the check (DNS rebinding) is refused.

#### Testing

`jobs/gc.test.ts`: an expired row sharing its object with an active row is deleted without purging the object (fails on the previous code).

### 2026-10-08 — GC keeps rollback history and honours retention

**Type:** bug fix
**PR / Branch:** feat/m0-safety-foundations
**Refs:** GC-02–GC-07, SNAP-04; product-analysis §3.7

#### What changed

- `gc.softDelete` uses each workspace's `retentionDays` (was a fixed 30 days) and always keeps the newest `HARMONIQ_GC_KEEP_VERSIONS` (default 10) versions per module+environment. `active` and `canary` are never touched.
- Snapshots follow the workspace retention window.
- `gc.hardDelete` purges bundle objects from the workspace's bucket before deleting rows; if purging fails, rows are kept and retried next run.
- Jobs and pg-boss use the schema-owner connection (`SYSTEM_DATABASE_URL`).

#### Why

A module not deployed for ~5 weeks lost its entire rollback history, contradicting "instant rollback to any previous version".

#### Testing

`jobs/gc.test.ts` now runs against real, aged data: keep-N floor, retention window, canary protection, purge-failure retry.

### 2026-09-13 — Implemented GC and Webhooks

**Type:** feature
**Refs:** GC-01, GC-02, GC-03, WHK-01, WHK-03, WHK-06, WHK-07, WHK-09

#### What changed

- Installed `pg-boss` into `@harmoniq/registry`.
- Created `app-jobs` plugin to initialize `pg-boss` and register background tasks.
- Implemented `gc.softDelete`, `gc.hardDelete`, and `gc.healthEventPurge` CRON jobs to enforce data retention policies.
- Implemented `webhook.deliver` queue worker with HMAC payload signing and exponential backoff.
- Added `POST /api/workspaces/:workspaceSlug/webhooks/dead-letters/:deadLetterId/retry` route to manually re-queue dead letters.
- Hooked webhook dispatch into the existing `deployRoutes`.
- Stubbed alert and staged rollout jobs (`alert.evaluate`, `rollout.advance`, `alert.auto_rollback`).

#### Why

Data lifecycles must be managed to prevent database bloat. Furthermore, robust webhooks are critical for integrating Harmoniq into existing enterprise ecosystems (e.g. notifying Slack/Teams or triggering E2E tests upon deployment).

#### Testing

- Wrote unit tests for GC job functions to verify Prisma query shapes.
- Wrote unit tests using `msw` for `webhook.deliver` to ensure HTTP success logging, 500 error backoff retries, and dead-letter exhaustion logic function flawlessly.
