# @harmoniq/registry

## 2.0.0

### Major Changes

- 58c3f4b: Breaking changes for operators:

  - New workspaces start without a default host app. Create the host app before registering modules, or pass `--host-app`/`HARMONIQ_HOST_APP` from the CLI and build plugin.
  - Production deploys validate the bundle by default (`HARMONIQ_VALIDATE_BUNDLES`; `0` turns it off). A bundle URL the registry can't reach, such as an internal CDN not on `HARMONIQ_OUTBOUND_ALLOW`, is refused with `422`.
  - `/metrics` answers `403` in production unless `HARMONIQ_METRICS_TOKEN`, `HARMONIQ_METRICS_PORT` or `HARMONIQ_METRICS_PUBLIC=1` is set.
  - Client errors that aren't an `AppError` carry status-named codes (`RATE_LIMITED`, `NOT_FOUND`, …) instead of `FST_…` or `BAD_REQUEST`.

  Also: `HARMONIQ_OUTBOUND_ALLOW` lets outbound requests reach internal targets; dependencies were updated to clear high and critical audit findings, including zod 4.
