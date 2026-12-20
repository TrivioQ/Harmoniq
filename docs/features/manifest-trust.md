# Feature: Signed and Private Manifests

> **Requirement IDs:** `MTR-01` – `MTR-11` (proposed)  
> **Status:** `planned`  
> **Phase:** Phase 10

Manifests that hosts can verify came from the registry (signatures pinned in the SDK), and manifests that aren't readable by anyone who guesses `workspace/host/env`.

---

## Overview

The evaluation (G7, s2) found:

- **Manifests are public and unsigned.** Anyone who knows or guesses the slugs reads module URLs, versions, commit SHAs and kill-switch reasons. Internal release metadata leaks.
- **The CDN copy is trusted blindly.** SRI protects each bundle against its manifest entry, but a compromised bucket or CDN can serve a manifest pointing at any URL with that URL's own hash. Hosts reading the CDN first (`cdnBaseUrl`) would load it.

Two independent features close this: **signatures** (integrity of the manifest, wherever it's served from) and **access control** (who can read it). Organization IP allowlists for delivery (POL-08, `requireDeliveryIp`) already cover networks; this adds credentials and less metadata.

**Who it serves:** security reviewers, internal (intranet) hosts, and anyone serving the published copy from a CDN or bucket they don't fully control.

## Requirements

| ID       | Requirement                                                                                                                                                            | Status     |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `MTR-01` | A workspace MAY enable manifest signing: an Ed25519 key pair per workspace, the private key sealed at rest with the instance keyring (INST-26).                        | 📋 Planned |
| `MTR-02` | Signed environments sign every manifest response (stable and canary variants) and the published copy, over a canonical serialization (RFC 8785).                       | 📋 Planned |
| `MTR-03` | Public keys are served as a JWKS (`/api/workspaces/:ws/manifest-keys`, public) and shown in the dashboard for pinning.                                                 | 📋 Planned |
| `MTR-04` | Keys rotate: a new key signs, old keys stay in the JWKS until retired; the SDK accepts any pinned key.                                                                 | 📋 Planned |
| `MTR-05` | The SDK MAY require signatures (`verify: { keys, required }`): an unsigned or invalid manifest is treated as a failed source, including persisted and fallback copies. | 📋 Planned |
| `MTR-06` | An environment's manifest access is `public` (default) or `token`; token environments answer `401` without a valid delivery token.                                     | 📋 Planned |
| `MTR-07` | Delivery tokens are read-only credentials for one host app's environments (manifest formats and health ingest), shown once, revocable, audited.                        | 📋 Planned |
| `MTR-08` | Token environments are not published to the public CDN location; they MAY publish to a private prefix for signed-URL or edge-authenticated delivery.                   | 📋 Planned |
| `MTR-09` | An environment MAY serve minimal metadata (`metadata: minimal`): no commit SHA, deployer or custom metadata, and a generic kill-switch reason.                         | 📋 Planned |
| `MTR-10` | Rate limits for token environments are per token, not per IP.                                                                                                          | 📋 Planned |
| `MTR-11` | Signing, access and metadata settings are audited and manageable from the API, dashboard and `harmoniq.yaml`.                                                          | 📋 Planned |

## Architecture Notes

### What is signed

The signed bytes are the manifest JSON canonicalized with RFC 8785 (JCS), without the `signature` field. The signature is a JWS (`alg: EdDSA`, `kid`) with a detached payload:

- **Registry responses**: header `X-Harmoniq-Signature: <protected>..<signature>`. The header is exposed via CORS like `ETag`. The body is unchanged, so unsigned clients keep working.
- **Published copy**: CDNs and buckets don't reliably keep custom headers, so the file embeds `"signature": { "kid", "alg", "jws" }`. The SDK strips it before canonicalizing.
- **Import maps and Native Federation manifests**: consumed natively by browsers and bundlers, which can't verify. Documented limitation: verification is an SDK feature.

Canary variants are built per cohort. They are signed when built and cached with the built manifest (`BuiltManifest` gains `signature`). Ed25519 signing takes microseconds, so cache misses stay well within the 50 ms target.

### Keys

`WorkspaceSigningKey { id (kid), workspaceId, publicJwk, sealedPrivateKey, status: active | retiring | retired, createdAt, retiredAt }`. Sealing reuses `services/crypto.ts` (`sealSecret`/`openSecret`) and the keyring, so `harmoniq-admin reseal` covers it. Rotation creates a new active key, moves the old one to `retiring` (still in the JWKS), and retires it after a configurable period (default 30 days).

### SDK verification

```ts
new HarmoniqClient({
  ...options,
  verify: { keys: [/* JWKs pinned at build time */], required: true },
});
```

Each fetched manifest (registry or CDN), persisted copy and `fallbackManifest` is verified. A failure is a source failure: the next source is tried, then the persisted copy, and `error` carries a `ManifestSignatureError`. Ed25519 is available in WebCrypto in current browsers. For older ones, a small pure-JS verifier is an optional import, so the core bundle doesn't grow.

The threat model is stated plainly in the docs. Signatures protect against a compromised CDN, bucket or network path between the CDN and the browser. They don't protect against a compromised registry or a compromised host bundle (which holds the pinned keys).

### Private manifests

`Environment.manifestAccess: public | token` (default `public`).

- **Delivery tokens** `hq_dlv_<id>_<secret>`: argon2-hashed like API keys, scoped to one host app (all or listed environments), with an optional expiry. They are created in the dashboard or API, never shown again, and revoked at once (the key-cache rules of KEY-05 apply).
- **Request**: `Authorization: Bearer hq_dlv_…` (SDK option `deliveryToken`) on manifest, import-map, federation-manifest and health-ingest routes. The token check runs before the cache lookup; the cache key doesn't change.
- **What a token protects**: in a browser the token is visible to that app's users. It stops anonymous scraping and slug guessing, and can be revoked and rotated. For real confidentiality, combine it with the org delivery IP allowlist (POL-08), an SSR host that fetches server-side, or mTLS at the ingress. The docs say this plainly.
- **Published copy**: not written to the public path for token environments. Slice 2 can add publishing to a private prefix for CDN signed URLs or cookies.

### Minimal metadata

`Environment.manifestMetadata: full | minimal`. Minimal drops `metadata`, `commitSha`, `deployedAt` and `deployedBy` from module entries and replaces `disabledReason` with "Switched off". Dashboards and authenticated APIs keep everything.

## Delivery slices

1. Signing (keys, JWKS, header and embedded signatures, SDK verification) and minimal metadata.
2. Token environments and delivery tokens, per-token rate limits, private publishing prefix.

## Open questions

- Instance-wide signing key (simpler) vs per workspace (isolation, tenant-controlled rotation)? Proposed: per workspace, matching the BYOB storage model.
- Should `required: true` also cover the persisted copy saved before signing was enabled? Proposed: yes; hosts that enable it accept one network round trip after upgrade.

## Breaking Changes

None by default: everything is opt-in per workspace or environment. Turning `token` access on breaks hosts without a token, by design; the dashboard warns before enabling.

---

## Change History

### 2026-12-19 — Design proposal

**Type:** docs  
**PR / Branch:** fix/findings-phase-4  
**Refs:** MAN-01, SRI-01, POL-08, KEY-05, INST-26; enterprise-shop evaluation G7

#### What changed

- Proposed Ed25519 manifest signatures with SDK pinning and rotation, token-protected environments with delivery tokens, and minimal-metadata manifests.

#### Why

Manifests are readable by anyone who guesses their slugs, and hosts can't tell a tampered CDN copy from a genuine one.

#### Testing

Docs only.
