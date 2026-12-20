# Northwind Shop: a multi-micro-frontend evaluation of Harmoniq

A small storefront made of **five independently released micro frontends** (`header`, `catalog`, `cart`,
`recommendations`, `checkout`) loaded by **one host shell that is built once**. Everything the host knows about
the remotes (URL, version, integrity hash) comes from Harmoniq at runtime. A second host app (`admin-console`) and an
organization with two workspaces cover the multi-host and multi-tenant cases.

The point of the example is not the UI. It is an **executable evaluation**: `e2e.mjs` drives the registry API,
the CLI and a real headless Chrome through ~120 checks and writes `results.json`. The assessment is in
**[FINDINGS.md](./FINDINGS.md)**.

```
remotes.mjs   "builds" every release of every MFE into cdn/<module>/<version>/index.js and computes its SRI hash
              (versions include a crashing build and an unparseable one, to test failure containment)
host/         the shell: HarmoniqClient (@harmoniq/client) + an error boundary + a tiny event bus shared by the MFEs
serve.mjs     CDN stand-in on :5090: host, remote bundles, the SDK build, and the registry's published manifests
stack.mjs     throwaway stack: embedded Postgres + the registry on :4100 (nothing else needs to be installed)
lib.mjs       API helpers
e2e.mjs       the scenarios (s1 … s21); results.json is its output
```

## Run it

```bash
pnpm install && pnpm build                     # once, from the repository root
cd examples/enterprise-shop

# terminal 1: registry + embedded Postgres. Raised rate limits because the suite deploys a lot.
EXTRA_ENV='{"HARMONIQ_DEPLOY_RATE_LIMIT":"2000","HARMONIQ_WRITE_RATE_LIMIT":"5000"}' node stack.mjs --reset

# terminal 2
node e2e.mjs                    # everything (~8 min; the alert and scheduler scenarios wait for 1-minute jobs)
node e2e.mjs --only=s8,s11      # some scenarios (s1-s3 always run: they create the workspace)
```

Needs Node 20+, Google Chrome (or `CHROME_PATH`), and ports 4100 (registry), 5090 (CDN), 54331 (Postgres) free.
Port 4000 is deliberately not used so the example does not collide with another local service.

To try it by hand after `e2e.mjs --only=s2`: `node serve.mjs`, then open
`http://localhost:5090/?workspace=<workspace in results.json>&registry=http://localhost:4100&cdn=http://localhost:5090`.
Query parameters of the host: `env`, `host`, `user`, `plan` (canary targeting), `poll`, `health=0`,
`overrides=0|1`, `envq=1` (+ `&harmoniq-env=…`).

## What the scenarios cover

| #   | Scenario                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------------------- |
| s1  | Workspace, two host apps, five modules, API keys                                                                      |
| s2  | Deploy to staging/production; manifest, ETag/304, import map, Native Federation manifest, published CDN copy          |
| s3  | Host composes five MFEs; cross-MFE events; telemetry tags                                                             |
| s4  | Deploy and rollback (previous / by version) reaching an **open page** with no rebuild and no reload                   |
| s5  | Promotion staging → production (same artifact)                                                                        |
| s6  | Kill switch (reason propagates, others unaffected)                                                                    |
| s7  | Bad releases: crash on mount, unparseable bundle; health reporting                                                    |
| s8  | Canary: sticky split, targeting rules, abort, promote                                                                 |
| s9  | Staged rollout bands and manual advance                                                                               |
| s10 | SRI enforcement in the browser, deploy-time validation, shared-dependency gate (`react ^19` vs host `^18`)            |
| s11 | RBAC, module ownership, module-scoped CI keys, approvals, self-approval, emergency bypass, freeze                     |
| s13 | Snapshots, diff, audit log, hash-chain verification, export, `/metrics`                                               |
| s14 | Webhooks, alert rule with **auto-rollback** driven by health reports                                                  |
| s15 | Registry down, CDN down, both down, fresh visitor; local overrides; environment from query                            |
| s16 | CLI: whoami, doctor, deploy (+SRI from file), manifest pull, GitOps import/plan                                       |
| s17 | Second host app; organization-shared module appearing in a sibling workspace                                          |
| s18 | Preview environments; scheduled deploy                                                                                |
| s19 | Tenant isolation, version immutability, **concurrent deploys**, manifest latency, quotas                              |
| s20 | The same MFE slug under two host apps                                                                                 |
| s21 | Delay before the published (CDN) manifest catches up when many tenants deploy at once                                 |

A failed check means "Harmoniq did not do what a reasonable platform team would expect"; each one is explained in
FINDINGS.md. Lines marked ⚑ in the output are observations that are not pass/fail (gaps, design notes, probes).
