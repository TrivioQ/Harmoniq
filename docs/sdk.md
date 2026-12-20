# Harmoniq SDK Reference

`@harmoniq/client` loads a host app's manifest from the registry and tells the app which URL and integrity hash to use for each remote module. It has no runtime dependencies and never sends credentials — manifests are public, and browsers must not hold API keys.

```bash
pnpm add @harmoniq/client
```

Every export, with its types, is in the generated API reference: `pnpm --filter @harmoniq/client docs:api` writes it to `packages/client/dist/api-docs` (TypeDoc).

## Core client

```ts
import { HarmoniqClient, EVENTS } from '@harmoniq/client';

const client = new HarmoniqClient({
  registryUrl: 'https://registry.acme.dev',
  workspaceSlug: 'acme',
  hostApp: 'consumer-portal',
  environment: 'production',
  pollIntervalMs: 30_000, // optional: pick up deploys and rollbacks without a reload
});

await client.init(); // safe to call many times; one load, one poll loop

const entry = client.getModuleEntry('checkout');
// { url: 'https://cdn.acme.com/checkout/1.2.3/remoteEntry.js', integrity: 'sha384-…', version: '1.2.3' }
```

| Option             | Default        | Description                                                                                                                              |
| ------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `cdnBaseUrl`       | —              | Read the published copy from your CDN first, the registry second (stable variant only)                                                   |
| `sources`          | registry       | Explicit manifest URLs to try in order (overrides `cdnBaseUrl`)                                                                          |
| `persist`          | `localStorage` | Where the last good manifest is kept across page loads; `false` disables                                                                 |
| `fallbackManifest` | —              | Manifest bundled with the build (`harmoniq manifest pull`), used when nothing is reachable or persisted                                  |
| `pollIntervalMs`   | off            | Re-fetch interval. Uses ETags, so unchanged manifests cost a 304.                                                                        |
| `maxBackoffMs`     | 60000          | Cap for exponential backoff (with jitter) after failed polls                                                                             |
| `timeoutMs`        | 5000           | Per-request timeout                                                                                                                      |
| `fetch`            | global         | Custom fetch implementation                                                                                                              |
| `userId`           | —              | Opaque user id for canary assignment, sent as `X-Harmoniq-User-Id` to the registry only. While set, the registry is asked before the CDN |
| `reportHealth`     | off            | `true` or `{ sampleRate, flushIntervalMs }`: send module load outcomes to the registry (batched, `sendBeacon`)                           |
| `context`          | —              | Targeting attributes, e.g. `{ plan: 'beta' }`, sent as `X-Harmoniq-Context` to the registry only (≤2 KB); `setContext()` changes them    |
| `anonymousCanary`  | `false`        | Without `userId`, give each browser a random id kept in `persist` storage so anonymous visitors take part in canaries                    |

| Method                                                                                    | Returns                                                                                                                              |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `init()`                                                                                  | Loads the manifest and starts polling. Rejects if the first load fails; call again to retry.                                         |
| `getManifest()`                                                                           | The full manifest (`schemaVersion: 2`) or `null`                                                                                     |
| `getModuleEntry(name)`                                                                    | `{ url, integrity, version }`, or `null` when missing or disabled                                                                    |
| `isModuleDisabled(name)`                                                                  | Kill switch: `{ reason }` when the module is disabled, else `null`                                                                   |
| `getModule(name)`                                                                         | The full module entry, including `dependencies`, `exposes`, `metadata`                                                               |
| `getScriptTag(name)`                                                                      | `<script type="module" … integrity crossorigin>` with escaped attributes                                                             |
| `getVariant()` / `getCohortId()`                                                          | Canary assignment: `stable` or `canary`, and the opaque cohort id (safe to send to analytics)                                        |
| `reportModuleLoad(name, { success, loadMs?, error? })` / `reportModuleError(name, error)` | Record a load outcome (no-op unless `reportHealth`)                                                                                  |
| `reportRenderError(name, error)`                                                          | A module that loaded but threw while mounting or rendering: a failed sample with `phase: "mount"` (alerts and canary gates count it) |
| `flushHealth()`                                                                           | Send queued reports now (also on page hide and `destroy()`)                                                                          |
| `setUserId(id \| null)`                                                                   | Change the user (e.g. after sign-in) and re-fetch so their variant applies immediately                                               |
| `getError()`                                                                              | Error from the last failed fetch, or `null`                                                                                          |
| `on(event, fn)`                                                                           | Subscribe; returns an unsubscribe function                                                                                           |
| `destroy()`                                                                               | Stop polling and remove listeners                                                                                                    |

**Events** (`EVENTS.*`): `manifestUpdate` (only when the content changes), `moduleDisabled` (`{ name, reason }`, when the kill switch turns a module off), `variantAssigned` (first assignment and changes), `manifestStale` (serving a persisted or bundled copy), `error` (each failed fetch).

**Kill switches and rollbacks on CDN-first hosts**: the registry publishes the CDN copy as part of every change (and again from its job queue), so it is usually current within seconds, but the CDN then caches it for up to `max-age` (30 s by default). Hosts that need a kill switch or rollback to apply within one poll should list the registry first in `sources` (keeping the CDN copy as the fallback), or serve the published copy with a shorter CDN TTL.

**Failures**: sources are tried in order. If all fail, the last manifest stays in use (stale beats broken) and polling backs off. On a cold start with every source down, `init()` uses the persisted copy, then `fallbackManifest`, and emits `manifestStale`; `getSource()` reports `network`, `persisted` or `fallback`. `init()` rejects only when none of these exist.

### Loading modules (SYS-03)

`loadModule(name)` loads a module's entry and resolves to its exports, using `loaderMode`:

| `loaderMode`      | Loads with                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `'esm'` (default) | Native `import()`, after a `<link rel="modulepreload" integrity>` so browsers that support it check the hash |
| `'systemjs'`      | `System.import()` (load SystemJS yourself); the hash is added to SystemJS's import map (`integrity`)         |
| `'amd'`           | A RequireJS-style `require([url], …)`; AMD loaders can't check hashes (see `strictIntegrity`)                |
| a function        | Your own loader: `(entry: { name, url, integrity, version }) => Promise<exports>`                            |

When the browser refuses an `esm` module because the bundle doesn't match its hash, `loadModule()` rejects with an `IntegrityError` (`module`, `version`, `url`; message `Integrity mismatch for header@1.1.0: …`) instead of the browser's generic "Failed to fetch dynamically imported module", and that message is what health reports record. (To tell a hash mismatch from a network error, the client fetches the bundle once more, without the hash, only after such a failure.)

```ts
const client = new HarmoniqClient({ ...options, loaderMode: 'systemjs', reportHealth: true });
await client.init();
const { mount } = await client.loadModule<{ mount: (el: Element) => void }>('checkout');
```

It rejects for modules that aren't in the manifest or are switched off, and reports the load time or the failure to module health when `reportHealth` is on. Module Federation hosts keep using `@harmoniq/mf-plugin`.

With `loaderMode: 'amd'`, a module that has an integrity hash loads unverified with one console warning. Set `strictIntegrity: true` to refuse such loads instead. In every mode the hash covers the module's entry file, not the chunks it imports.

### Canary releases

```ts
const client = new HarmoniqClient({ ...options, cdnBaseUrl, userId: currentUser?.id });
client.on(EVENTS.variantAssigned, ({ variant, cohortId }) =>
  analytics.track('variant', { variant, cohortId })
);
// later, after sign-in:
await client.setUserId(user.id);
```

Canaries can also target users: with `context: { plan: 'beta' }` (or `setContext()`), a canary whose rules include `plan ∈ beta` is always served, whatever its percentage. Don't put secrets or personal data in the context.

The registry decides the variant per user and module; the CDN copy is always stable, so with a user id the registry is asked first and the CDN is the fallback. Use an opaque id: the registry never echoes it, only `cohortId`.

### Kill switch

A module disabled from the dashboard or `harmoniq disable` stays in the manifest with `disabled: true`. `getModuleEntry()` then returns `null`, `useRemoteModule()` (React), `useHarmoniq()` (Vue) and `getModule()` (Angular) report `disabled` and `disabledReason` instead of an error, and `@harmoniq/mf-plugin` refuses to load the remote, so your error boundary renders a fallback. Hosts on an SDK older than this see the module as normal: upgrade before relying on the kill switch.

In an organization, modules shared by another workspace appear in the manifest like your own, with `shared: true` and `ownerWorkspace`; they load the same way. A module of your own with the same name takes precedence.

### Module health

With `reportHealth: true` the client batches load outcomes and sends them to the registry, which shows success rate and load times per module, split by stable and canary, in the dashboard. `@harmoniq/mf-plugin` reports every remote's first load automatically; other loaders call `reportModuleLoad` / `reportModuleError`. Reports carry the module version from the manifest; overridden modules are never reported. Use `sampleRate` on high-traffic hosts.

### Error tracking and traces

`client.getTelemetryTags()` returns what this page runs: `harmoniq.variant`, `harmoniq.cohort`, `harmoniq.environment`, `harmoniq.manifest`, `harmoniq.source` and `mf.<module>` → version. Keys are valid OpenTelemetry attribute names and at most 32 characters (Sentry's tag limit), so the same object works for span attributes.

```ts
import * as Sentry from '@sentry/browser';
import { datadogRum } from '@datadog/browser-rum';
import { harmoniqSentry } from '@harmoniq/client/sentry';
import { harmoniqDatadog } from '@harmoniq/client/datadog';

harmoniqSentry(client, Sentry); // tags + a `harmoniq` context, updated on every manifest change
harmoniqDatadog(client, datadogRum); // `harmoniq` RUM global context (v5 or v4 API)
span.setAttributes(client.getTelemetryTags()); // OpenTelemetry
```

Both adapters take the vendor SDK as an argument, so `@harmoniq/client` keeps no dependencies, and return a function that stops syncing. Filter errors by `harmoniq.variant:canary` to see what a canary breaks.

### Surviving a registry outage

```ts
import fallbackManifest from './harmoniq-fallback.json'; // harmoniq manifest pull --env production --out …

new HarmoniqClient({
  registryUrl: 'https://registry.acme.dev',
  cdnBaseUrl: 'https://cdn.acme.dev', // in front of the bucket the registry publishes to
  fallbackManifest,
  workspaceSlug: 'acme',
  hostApp: 'consumer-portal',
  environment: 'production',
});
```

## React

```tsx
import { HarmoniqProvider, useRemoteModule } from '@harmoniq/client/react';

<HarmoniqProvider options={options} fallback={<Spinner />}>
  <App />
</HarmoniqProvider>;

function CheckoutSlot() {
  const { url, integrity, loading, error } = useRemoteModule('checkout');
  // load `url` with your module loader; re-renders when a new version is deployed
}
```

- Renders during SSR (the provider never returns `null`); loading starts in the browser.
- `fallback` is shown until the first manifest loads; without it, children render immediately and hooks report `loading`.
- Pass `client` instead of `options` to share a client with non-React code.
- Also exported: `useManifest()`, `useHarmoniqError()`, `useHarmoniqClient()`.

## Vue

```ts
import { createHarmoniq, useHarmoniq } from '@harmoniq/client/vue';

app.use(createHarmoniq(options));

// in setup()
const { url, integrity, version, loading, error } = useHarmoniq('checkout');
```

## Angular

```ts
import { HARMONIQ_OPTIONS, HarmoniqService } from '@harmoniq/client/angular';

providers: [{ provide: HARMONIQ_OPTIONS, useValue: options }];

constructor(harmoniq: HarmoniqService) {
  harmoniq.getModule('checkout').subscribe(({ url, integrity, loading, error }) => { … });
}
```

`HarmoniqService.manifest$` emits every new manifest.

## Local overrides and preview links

Point a deployed host at a module running on your machine — no host rebuild:

```ts
new HarmoniqClient({ ...options, allowOverrides: process.env.NODE_ENV !== 'production' });
```

```
https://staging.acme.com/?harmoniq-override=checkout@http://localhost:5001/remoteEntry.js
```

Several: comma-separate them. Overrides can also live in `localStorage['harmoniq:overrides']` (`{"checkout":"http://localhost:5001/remoteEntry.js"}`) or the `overrides` option. Overridden modules skip integrity checks, emit `overrideActive` and log a warning; only `http(s)` URLs are accepted. Keep `allowOverrides` off in production.

To let only your own dev servers be used, give origins: `allowOverrides: { origins: ['http://localhost:5173'] }`. Overrides from the query string and `localStorage` then apply only when their URL is on one of them (those set with the `overrides` option always do). An override runs any script on your page, so in production keep it off, and keep `script-src` in your Content-Security-Policy to the origins you load modules from: a URL outside it is refused by the browser even if an override names it.

**Render errors** (G3): a module that loads fine and then throws while mounting is the commonest failure, and the SDK can't see it by itself. Wrap the module's UI so those errors become health samples (`phase: "mount"`, counted by alerts, canary gates and auto-rollback, shown as "while mounting" in the dashboard):

```tsx
import { RemoteErrorBoundary } from '@harmoniq/client/react';
<RemoteErrorBoundary module="header" fallback={<p>Header unavailable</p>}>
  <RemoteHeader />
</RemoteErrorBoundary>;
```

In Vue call `useRenderErrorReporting('header')` in the setup of the component that renders the module; in Angular call `HarmoniqService.reportRenderError(name, error)` from your `ErrorHandler`; elsewhere `client.reportRenderError(name, error)`.

For preview environments, `environmentFromQuery: 'harmoniq-env'` lets `?harmoniq-env=pr-123` select the environment (non-production hosts only).

## Module Federation 2.0

`@harmoniq/mf-plugin` resolves remotes from the manifest inside the MF runtime, so components keep using `loadRemote('checkout/Page')` (or static `import`s) unchanged.

```ts
import { init, loadRemote } from '@module-federation/enhanced/runtime';
import { HarmoniqClient } from '@harmoniq/client';
import { harmoniqPlugin } from '@harmoniq/mf-plugin';

const client = new HarmoniqClient({ ...options, pollIntervalMs: 30_000 });
init({ name: 'host', remotes: [], plugins: [harmoniqPlugin(client)] });

const { CheckoutPage } = await loadRemote('checkout/CheckoutPage');
```

- Each request is resolved against the current manifest; remotes missing from your static config are added.
- New deploys and rollbacks are hot-swapped (`registerRemotes(…, { force: true })`); the next `loadRemote` gets the new version.
- Remote entry scripts get `integrity` and `crossorigin` from the manifest (SRI-04).
- Options: `remoteNames` (MF remote name → Harmoniq module name), `strict` (refuse remotes not in the manifest).
- Reports each remote's first load (time or error) to `client.reportModuleLoad` when the client has `reportHealth` on (`reportLoads: false` to disable).
- `harmoniqRemotes(client)` returns `{ name, entry }[]` for `init({ remotes })` when you prefer static registration.
