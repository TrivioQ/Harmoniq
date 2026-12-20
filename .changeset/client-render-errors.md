---
'@harmoniq/client': minor
---

Report errors a module throws after loading: `reportRenderError(name, error)` sends a failed health sample with `phase: "mount"`, which alerts, canary gates and auto-rollback count. Adds the React `RemoteErrorBoundary`, the Vue `useRenderErrorReporting(name)` and `HarmoniqService.reportRenderError` for Angular. `allowOverrides` also takes `{ origins: [...] }`: overrides from the query string and `localStorage` then apply only on those origins.
