---
'@harmoniq/cli': minor
---

Add the global `--host-app <slug>` option (`HARMONIQ_HOST_APP`): module commands address `--module` as `<hostApp>/<slug>`, for a slug that exists in several host apps of the workspace. `doctor` uses it when `--host` isn't given.
