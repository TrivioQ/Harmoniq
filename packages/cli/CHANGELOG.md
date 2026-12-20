# @harmoniq/cli

## 1.3.0

### Minor Changes

- 635fa6b: `doctor` without `--host` checks every host app that has the environment (lines prefixed with the host app), and fails only when none of them has the module.
- 9ad94a9: Add the global `--host-app <slug>` option (`HARMONIQ_HOST_APP`): module commands address `--module` as `<hostApp>/<slug>`, for a slug that exists in several host apps of the workspace. `doctor` uses it when `--host` isn't given.

## 1.2.0

### Minor Changes

- 7c6c0d1: `harmoniq deploy` computes the integrity from the bundle at `--url` when neither `--integrity` nor `--file` is given. JSON output of `deploy` and `promote` now includes `manifestUrl` and `changeUrl`, and a pending approval includes `approvalUrl`.
- 623cd8e: Workspace as code: `harmoniq plan`, `harmoniq apply` and `harmoniq import` read and write `harmoniq.yaml` (host apps, environments, approval policies, freezes, modules and owners, webhooks, alert rules). `${VAR}` references are read from the environment; `plan --detailed-exitcode` exits with 7 when the workspace differs from the file.
