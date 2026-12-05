# Aggregator service

`services/aggregator` keeps Leta's job feed current and powers "import a job from a URL". It is
a zero-dependency Node 22+ service: no npm packages at runtime, only `node:*` modules and
`packages/core`. One container image runs on all three runtimes: Cloud Run in production,
Azure Container Apps in the lab, and Kubernetes locally.

Related reading:
- How to run it: [services/aggregator/README.md](../../services/aggregator/README.md)
- Operations: [runbook.md](runbook.md)
- Infrastructure: [infrastructure.md](infrastructure.md)
- Delivery pipeline: [ci-cd.md](ci-cd.md)
- Sourcing rules: [aggregation-policy.md](aggregation-policy.md)

## Product rule

Listings come **only** from official APIs and feeds whose terms allow automated use. These are
SAM.gov, the public Greenhouse and Lever job-board APIs, licensed aggregator APIs, and public
RSS/Atom feeds.

Login-walled platforms are **never fetched**. That covers Field Nation, WorkMarket and any
registry entry with `listingsVisibility: 'login_required'`. The URL import API answers such a
URL from the registry alone with `422 login_walled`, before any network request. A test asserts
that zero requests are made. The `leta-no-fetch-login-walled-platform` Opengrep rule in CI fails
any code that hard-codes a fetch to those hosts.

## Two entry points, one image

| Entry point | Command | Runs as | Purpose |
| --- | --- | --- | --- |
| Ingest | `node src/ingest.js --once [--source id]… [--dry-run] [--force] [--json]` | Cloud Run Job (prod), ACA Job (lab), CronJob (k8s) | Pull listings, diff them into `jobs`, close vanished ones, send saved-search alerts |
| API | `node src/server.js` (image default `CMD`) | Cloud Run service (prod), Container App (lab), Deployment (k8s) | `POST /v1/import/url`, `GET /healthz`, `GET /readyz` |

Ingest exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Status `ok`, `partial` or `idle` |
| `1` | Every attempted source failed |
| `2` | Usage error |
| `3` | Fatal, such as credentials or an unreadable `ingest_state` |

Only code 1 or 3 marks a Cloud Run job execution as failed.

## Source layout

| Path | Responsibility |
| --- | --- |
| `src/config.js` | Every environment variable, parsed and validated once |
| `src/core.js` | The only import point into `packages/core`: schema, registry, importers, filters, pay, taxonomy |
| `src/ingest/runner.js` | Orchestration: state, due checks, write budget, diff, closures, health, run summary |
| `src/ingest/config.js` | Per-source config resolution (Firestore, then env, then registry) |
| `src/connectors/*.js` | One module per upstream type, plus `common.js` (contract and helpers) |
| `src/firestore/` | Firestore REST v1 client: `getDoc`, `batchGet`, `runQuery`, `commit`, `commitChunked`, transforms |
| `src/auth/tokens.js` | Google access-token providers (`metadata`, `azure-wif`, `adc-token`, `none`) |
| `src/auth/firebase-jwt.js` | Firebase ID-token verifier (RS256 against Google's JWKs) |
| `src/alerts/alerts.js` | Saved-search matching, in-app notifications, Resend e-mail digests |
| `src/importer/` | URL import (Greenhouse/Lever APIs, JSON-LD `JobPosting`) |
| `src/net/safe-fetch.js` | SSRF-hardened HTTPS GET for user- and console-supplied URLs |
| `src/feeds/` | XML/RSS/Atom/RDF parser (no DTD, no XXE) and a streaming RFC 4180 CSV parser |
| `src/log.js`, `src/otel.js` | JSON logs with redaction; OTLP/HTTP JSON exporter (no SDK) |

## An ingest run

```text
node src/ingest.js --once
  │
  ├─ read  config/aggregator                      (1 read; missing/unreadable → env + registry only)
  ├─ batchGet ingest_state/{sourceId} for every auto-ingest source   (1 read per source)
  ├─ order sources oldest lastRunAt first          (a source starved by the cap goes first next time)
  │
  └─ for each source  ── own try/catch, own timeout (INGEST_CONNECTOR_TIMEOUT_MS) ──────────────┐
       ├─ resolve config (Firestore → env → registry)                                            │
       ├─ disabled? → skip (0 writes)   not due (minIntervalMinutes)? → skip (0 writes)          │
       ├─ missingConfig()? → "skipped" + reason (state/health meta: 2 writes)                    │
       ├─ writeAllowance = floor((cap − used − 1) / sourcesLeft)     fair share; leftovers roll on │
       ├─ connector.fetch(ctx)               upstream requests, counted against the daily budget  │
       ├─ normalize: core createJob → titleFilter → validateJob → drop expired → dedupe by id     │
       ├─ diff against state.jobs {id: {h: contentHash, s: lastSeenDay, e: expiresAt}}            │
       │     new id → create · id in state.closed → reopen · hash changed → update · else unchanged│
       │     first run (no state doc): batchGet existing job ids → reopen, keeping firstSeenAt     │
       ├─ closures (snapshot vs window rules below)                                               │
       ├─ ops in priority order create → reopen → update → close; cut at allowance − 2            │
       │     the rest is DEFERRED (not recorded in state, so the next run redoes it)              │
       ├─ commitChunked(writes)                        only committed ops update the state        │
       └─ commit ingest_state/{id} + sources_health/{id} together (2 writes)  ────────────────────┘
  │
  ├─ alerts for jobs CREATED in this run (best effort; never fails the run)
  └─ write ingest_runs/{runId}   (1 write, only if a source was attempted)
```

Write details:

| Operation | What is written |
| --- | --- |
| **create** | The full job document, plus `firstSeenAt`, `updatedAt`, `closedAt: null` and `ingest: {connector, sourceId, runId, fetchedAt}` |
| **update / reopen** | A merge with the staff-owned fields (`featured`, `featuredUntil`, `visibility`) stripped. These never overwrite `firstSeenAt` or staff edits. |
| **close** | A merge of `{status: 'closed', closedAt, updatedAt, ingest}`. The job id moves to `state.closed`, kept for 30 days, so a reappearing job keeps its history. |
| **Skipped or failed source** | Writes only state metadata (`budget`, `lastRunAt`). The `jobs` map in the state doc is untouched. |

`sources_health/{sourceId}` holds:
- `lastStatus` and `lastRunId`
- the counts and up to 5 `warnings`
- `requestsToday` and `activeJobs`

On success it also sets `lastSuccessAt` and resets `consecutiveFailures` to 0. On failure it sets
`lastError` and `lastErrorAt`, and increments `consecutiveFailures` server-side. A skipped source
records `skipReason`.

### Snapshot and window semantics

| | Snapshot connectors (Greenhouse, Lever, SAM CSV runs) | Window connectors (SAM API runs, Adzuna, RSS) |
| --- | --- | --- |
| What a run returns | The **complete** current listing | Recent results only |
| When a job closes | It is missing from a **complete** run | `expiresAt` has passed, or it has been unseen for more than `staleAfterDays` (SAM 45, Adzuna 21, RSS 30) |
| Safety | `complete: false` (any sub-request failed or was truncated) skips closures for that run. **Mass-close guard:** an empty result while state has more than 3 jobs closes nothing and logs a warning. | Expiry and staleness only |

A connector can override `snapshot` per run. SAM does: CSV runs are snapshots and API runs are
windows. If a connector returns `notModified: true` (an HTTP 304 on a conditional GET), the run
counts every known job as unchanged and closes only the ones whose deadline has passed.

### Quota math (Firestore free quota: 50k reads, 20k writes per day)

The project is on Blaze. Cloud Run requires it, and the same daily free Firestore quota applies.
With the hourly Scheduler trigger:

| Item | Per run | Per day (24 runs) |
| --- | --- | --- |
| Reads: `config/aggregator` + one `ingest_state` per source (5 sources) | 6 | ~144 |
| Reads: alerts, only when a run created jobs | number of active alerts, plus 2 per matched user | small |
| Reads: bootstrap reconciliation | once per source, ever | — |
| Writes: hard cap (`INGEST_MAX_WRITES_PER_RUN`) | ≤ 300 | worst case 7,200 (36 % of 20k) |
| Writes: steady state (2 per attempted source + diffs + 1 summary) | ~5–30 | ~150–700 |

Sources have their own `minIntervalMinutes` in the registry:

| Source | Interval |
| --- | --- |
| SAM | 6 h |
| Greenhouse / Lever / RSS | 2 h |
| Adzuna | 3 h |

A source that is not due costs no writes, so an hourly trigger stays cheap. The cap is
fair-shared, never exceeded, and only defers work. A large backfill drains over a few runs.

## Configuration resolution

`src/ingest/config.js` resolves every field in this order. The first non-empty value wins:

1. **Firestore** `config/aggregator` → `sources.<sourceId>.<field>`. Staff edit this with the
   `sources.manage` permission.
2. **Environment** variables, such as `GREENHOUSE_BOARDS`, `SAM_NAICS` and
   `<TYPE>_MIN_INTERVAL_MINUTES`, `<TYPE>_TITLE_FILTER` and `<TYPE>_DAILY_REQUEST_BUDGET`.
3. **Registry** defaults in `packages/core/src/registry.core.js` → `connector.*`.

**Secrets come only from the environment.** The Firestore override block is sanitized first:
`SECRET_FIELDS` strips the following, even if someone puts them there:
- `apiKey`, `appId`, `appKey`
- `keyEnv`, `appIdEnv`, `appKeyEnv`, `boardsEnv`, `companiesEnv`, `feedsEnv`
- `csvUrl`

A console user can therefore never redirect a secret into a different env var or point the SAM
extract at another host. `SAM_API_KEY_ISSUED_AT` is also env-only.

`node src/cli.js sources` prints the resolved config with secrets masked.

## Connector contract

Each module in `src/connectors/` default-exports:

```js
{
  type: 'greenhouse',              // matches registry connector.type
  snapshot: true,                  // default semantics (a run may override, see above)
  staleAfterDays: null | number,   // window connectors only
  defaultDailyRequestBudget: null | number,
  missingConfig(config) → string | null,   // reason to SKIP (not an error), e.g. no API key
  async fetch(ctx) → {
    items,          // createJob() inputs; the runner normalizes, validates, filters and diffs
    complete,       // false = something failed or was truncated → no snapshot closures
    warnings,       // strings, surfaced in the run summary and sources_health (first 5)
    snapshot?,      // per-run override of `snapshot`
    notModified?,   // upstream said 304; only expired jobs may close
    cursor?,        // persisted in ingest_state.cursor and handed back next run
    stats?,         // free-form numbers copied into the run summary
  }
}
```

The runner passes this `ctx`:

| Field | Meaning |
| --- | --- |
| `source` | The registry entry |
| `config` | The resolved config |
| `log` | Child logger with `sourceId` |
| `now` | Run time |
| `signal` | Aborts on SIGTERM, the run timeout or the connector timeout |
| `sleep(ms)` | Abort-aware sleep |
| `cursor` | Value returned last run |
| `http.json(url, opts)` | Parsed JSON, 20 s timeout. Retries once, or **0** times when the source has a daily request budget, because retries would burn quota. |
| `http.safeText(url, opts)` | Body via the SSRF-safe fetcher (use for any URL that comes from config) |
| `http.stream(url, opts)` | Streaming GET for large **fixed** official extracts. A 304 or non-2xx comes back as a status, not an exception. |

Every `http.*` call counts against the source's `dailyRequestBudget`. `ingest_state.budget`
tracks it per UTC day. Once the budget is reached, `BudgetExhaustedError` is thrown.
`stream(…, { budgeted: false })` opts out, which SAM uses for its no-quota CSV.

Connectors never touch Firestore and never see other sources' data.

### Adding a connector

1. **Registry entry**. The lead owns `packages/core/src/registry.*.js`. Add a source with
   `access.integrationMode: 'auto_ingest'` and a `connector: { type, minIntervalMinutes, … }` block
   holding non-secret defaults and the *names* of env vars for secrets (`keyEnv` and so on). Then
   run `node scripts/registry/build-registry.mjs`.
2. **Module**. Create `src/connectors/<type>.js` implementing the contract. Use `ctx.http` only
   (never global `fetch`) so budgets, timeouts and SSRF rules apply. Validate any slug that goes
   into a URL path with `SLUG`. Map to `createJob` inputs.
3. **Register** it in `src/connectors/index.js` (`CONNECTORS`).
4. **Env mapping**. Add a `case '<type>'` to `src/ingest/config.js`, add any new secret field names
   to `SECRET_FIELDS`, and document the variables in `services/aggregator/.env.example`.
5. **Tests**. Save a recorded fixture under `test/fixtures/`, then write a test in
   `test/connectors.test.js` using `fakeHttp`/`ctxFor`. Cover the mapping, auth failure, empty and
   partial results, and that `validateJob` passes. Tests never hit the network.
6. **Docs**. Update this page, the README source table, and the runbook if the upstream has keys
   or quotas.
7. **Dry-run** against the real upstream:
   `node src/ingest.js --once --dry-run --source <id> --json`.

## Shipped connectors

### SAM.gov (`sam`, source `sam-gov`)

There are two official paths. The connector chooses one per run.

| | Nightly CSV extract | Get Opportunities API v2 |
| --- | --- | --- |
| Auth | **None** | `SAM_API_KEY` (personal keys: about 10 requests/day) |
| Size / cost | ~241 MB, Windows-1252, regenerated ~04:30 GMT. Conditional GET (`If-None-Match` / `If-Modified-Since`), so an unchanged file costs one 304. | One **unfiltered** window query, `postedFrom` = yesterday, `postedTo` = today, `limit=1000`, `ptype=o,k,r,p,s` |
| Semantics | **Snapshot** (it lists every active notice) | **Window** (`staleAfterDays` 45) |
| Paging | Streamed and parsed as it downloads | `offsetMode` `page` (default; unverified upstream) or `record`. Capped by `maxRequestsPerRun` (default 3) and `dailyRequestBudget` (default 8). |

How a run behaves:
- **Mode `auto`** (the default) uses the CSV on the first run of each UTC day. Later runs use the
  API when a key is set, or the CSV again otherwise. `csv` and `api` force one path.
- **Local filtering.** Both paths keep only solicitations, combined synopsis/solicitations,
  sources sought, presolicitations and special notices. They then filter locally on NAICS prefixes
  (`541512, 541513, 541519, 811210, 238210, 561621`), PSC codes
  (`DE01, DG01, DE02, DC01, DD01, J059, N059, J063, N063`) and optional states. A notice matches
  on NAICS **or** PSC.
- **Auth failure fails closed.** A 401 or 403, or an **empty-body 404** on the first API call, is
  an auth failure. That is what an expired or invalid key looks like, as observed on 2026-12-04.
  The source fails with `SamAuthError` and the message never contains the key. A 404 *with* a
  body on page 0 means "no data". A 403 or 429 after an earlier success means the quota ran out:
  the run is marked partial with a warning.
- **The key is kept out of every output.** `api_key` is redacted from every logged or stored URL
  (`redactUrl`), and the logger redacts any `*api_key*` field.
- **Fields.** The `description` field, which is a URL that costs a request, is **never fetched**.
  CSV runs use the embedded description text, truncated to 400 characters, in the summary.
- **Links and apply flow.** `externalUrl` is always `https://sam.gov/opp/{noticeId}/view`, because
  `uiLink` only works for contracting officers. `applyMode` is `external_guided` with two
  `applySteps`: an active SAM.gov entity registration (linked), and "respond per the notice's
  instructions before the deadline". `requirements` holds the set-aside. The misspelled
  `reponseDeadLine` is read too.
- **Key-age warnings.** Keys expire every 90 days. With `SAM_API_KEY_ISSUED_AT` set, every run
  checks the key's age:
  - from **day 75** it logs at WARNING;
  - from **day 85** it logs at ERROR;
  - each warning carries `samKeyAgeLevel` and `samKeyAgeDays` and is pushed into the run warnings,
    which end up in `sources_health/sam-gov`.

  See [runbook.md](runbook.md#samgov-api-key-rotation).

A real dry run of the no-key CSV path on 2026-12-05:

| Measure | Value |
| --- | --- |
| Rows read | 76,717 (240,981,436 bytes) |
| Time | ~29 s |
| NAICS/PSC/type matches | 2,233 |
| Already past their response deadline (dropped) | 1,756 |
| Valid open notices | 477 |
| First (empty-state) run | 297 created, **180 deferred** by the 300-write cap and picked up on the next run |

Because of the extract's size, the ingest container is given 512 MiB.

### Greenhouse (`greenhouse`, source `ats-greenhouse`)

- Uses the public Job Board API, `boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true`,
  for each configured board token. It is a **snapshot**.
- A board that returns 404 counts as empty and doesn't mark the run incomplete. Any other error
  does mark it incomplete.
- HTML content is entity-decoded, and pay comes from `pay_input_ranges`.

### Lever (`lever`, source `ats-lever`)

- Uses the public Postings API, `api.lever.co/v0/postings/{company}?mode=json`. An `eu:` prefix
  switches to `api.eu.lever.co`. It is a **snapshot**.
- Field mapping:
  - `salaryRange` maps to pay and its interval to a period.
  - `commitment` maps to kind.
  - `workplaceType` maps to remote/on-site.
  - Requirement lists map to `requirements`.

### Adzuna (`adzuna`, source `adzuna`)

- **Inert unless both `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` are set.** `missingConfig` skips it.
- Displaying Adzuna results for this use **requires an Adzuna commercial licence** and the
  "Jobs by Adzuna" attribution logo at **at least 116×23 px** wherever the listings appear. The UI
  part is the lead's.
- It is a **window** (`staleAfterDays` 21) with a default budget of 200 requests/day and a
  2.5 s delay between requests. A 401 or 403 fails the source.
- It keeps `redirect_url`, ignores predicted salaries, and treats amounts under 300 as hourly.

### RSS / Atom / RDF (`rss`, source `rss-feeds`)

- Feeds are configured as `"name|url|kind"` (env) or objects (Firestore). The URLs are **https
  only**.
- Every feed is fetched through `http.safeText`, which is the SSRF-safe fetcher with a
  feed-content-type allowlist, a 5 MB cap and a 15 s timeout.
- The parser ignores DTDs and never expands custom entities, so XXE and "billion laughs" input
  do nothing.
- Item ids are `fnv1a64(feedUrl|guid)`. It is a **window** (`staleAfterDays` 30). Each feed can
  have its own `titleFilter`.

### Follow-up: a generic open-data connector (Socrata / ArcGIS)

This is designed but not built. The candidates from `docs/research/sources-government.md`:

| Candidate | Verdict |
| --- | --- |
| Virginia eVA open data (`virginia-eva-open-data`) | **Not useful for listings.** The CKAN/CSV data is *purchase orders* (buyer and spend intelligence), not open solicitations. |
| DC OCP "Solicitations from PASS" (`dc-ocp`) | Good fit. ArcGIS REST `MapServer/19/query?where=EVENTDISPLAYSTATUS='OPEN'&f=json` (`f=geojson` fails), `maxRecordCount` 1000, page with `resultOffset`. CC BY 4.0, credited as "Open Data DC / OCP". There is one row per NIGP code, so **dedupe on `SOLICITATIONNUMBER`**: 41 rows became 24 solicitations on 2026-12-04. |
| Montgomery County MD (`montgomery-county-md-solicitations`) | Socrata dataset `di6a-s568` (`/resource/di6a-s568.json`), about 30 active rows, updated daily. **The licence field is empty, so check dataMontgomery's terms before enabling.** |

The proposed shape is one `opendata` connector type driven entirely by registry config. This
needs no code per dataset:

```js
connector: {
  type: 'opendata',
  flavor: 'arcgis' | 'socrata',
  url: 'https://maps2.dcgis.dc.gov/…/MapServer/19/query',   // fixed in the registry, never console-editable
  where: "EVENTDISPLAYSTATUS='OPEN'",                          // ArcGIS where / Socrata $where
  pageSize: 1000,
  dedupeBy: 'SOLICITATIONNUMBER',
  map: { title: 'SOLICITATIONTITLE', postedAt: 'ISSUANCEDATE', expiresAt: 'CLOSEDATE',
         solicitationNumber: 'SOLICITATIONNUMBER', summary: 'SYNOPSIS', poster: 'AGENCY_NAME' },
  fixed: { kind: 'bid', location: { city: 'Washington', state: 'DC' } },
  attribution: 'Open Data DC / OCP, CC BY 4.0',
  minIntervalMinutes: 720,
}
```

It would return a **snapshot** (the query returns every open row) and use `http.json` with a
small budget. It would add `url` to `SECRET_FIELDS`-style protection, so the URL is not
console-editable, and ship with recorded fixtures per flavor.

## Saved-search alerts

These run after ingest, only for jobs **created** in this run that are listable now. They never
fail the run.

1. **Find active alerts.** A collection-group query on `alerts` where `active == true` reads
   `users/{uid}/alerts/{alertId}` and stops at `ALERTS_MAX_ALERT_DOCS` (2000). The query is
   `doc.query`, or the doc itself.
2. **Match.** Each alert is evaluated with core `matchJob`.
3. **Look up users.** `batchGet` reads `entitlements/{uid}`, because only `plan == 'pro'` gets
   alerts, and `users/{uid}` for the e-mail address.
4. **Notify in-app.** It writes `users/{uid}/notifications/{runId}-{alertId}`, one per alert per
   run, in the data-model shape `{ type: 'job_alert', title, body, jobId?, url, read, createdAt }`
   plus extras (`alertId`, `alertName`, `count`, `jobIds`, up to 10 job cards, `runId`). `url` is
   site-relative (`/jobs.html#job=<id>` for one match, `/jobs.html` otherwise), because the portal
   only follows local links. It also merges `lastNotifiedAt` and `lastMatchCount` into the alert.
   This step is capped by `ALERTS_MAX_NOTIFICATIONS_PER_RUN` (50).
5. **E-mail.** This only happens when `RESEND_API_KEY` is set and the alert has
   `channel: 'email'` (the default channel is `in_app`). Each
   user gets **one digest e-mail per run** via the Resend API, with
   `Idempotency-Key: {runId}-{uid}` so a retried run never double-sends. It is capped by
   `ALERTS_MAX_EMAILS_PER_RUN` (25).

There are no Firebase Extensions and no `mail/` collection. Extensions shut down on
2027-03-31; see `docs/research/infrastructure-costs-2026-12.md`.

## URL import API

`POST /v1/import/url` takes `{ "url": "https://…" }` and returns `{ drafts, warnings }`.

### Request pipeline

Requests are checked in this order:

1. **Per-IP rate limit.** A token bucket allows `RATE_LIMIT_IP_PER_MIN` (30) per IP. The client IP
   is taken `TRUST_PROXY_HOPS` from the right of `X-Forwarded-For`; that value is 1 on Cloud Run
   and ACA.
2. **Bearer Firebase ID token.**
   - Verified RS256 with `node:crypto` against Google's securetoken JWKs. The JWKs are cached per
     `Cache-Control: max-age`, and an unknown `kid` triggers at most one refetch per minute.
   - Checks: `iss = https://securetoken.google.com/<project>`, `aud = <project>`, and
     `exp`/`iat`/`auth_time` with 30 s skew. `sub` must be at most 128 characters.
   - Failure returns **401** with `WWW-Authenticate`.
3. **Per-uid rate limit.** `RATE_LIMIT_UID_PER_MIN` (10).
4. **Body.** `Content-Type: application/json` (otherwise **415**), at most 16 KB (otherwise
   **413**), valid JSON (otherwise **400**).
5. **Importer** (`src/importer/url-import.js`):
   1. An absolute http(s) URL of at most 2048 characters, otherwise `400 invalid_url`.
   2. **A login-walled registry host returns `422 login_walled`. No request is made.**
   3. A Greenhouse job URL goes to the Job Board API. A Lever posting URL goes to the Postings
      API. Hosts are fixed and slugs are validated.
   4. Any other URL must be **https** (otherwise `400 https_required`). It is fetched through
      `safeFetch`, then the JSON-LD `JobPosting` is converted with core `jobPostingToInput` and
      `toDraft`. The draft has status `draft`, source `leta-client`, an id scoped to the user, and
      an `import` block.
   5. With no JSON-LD, the response is a title-only draft with a warning. With nothing usable, it
      is empty drafts plus a hint to paste the text instead.

The API never writes to Firestore. The browser shows the drafts and saves them through the
`clientSaveJobs` callable.

### SSRF defenses (`safeFetch`)

- https only, default port only, no credentials in the URL.
- A hostname deny-list: `localhost`, `*.localhost`, `*.local`, `*.internal`, metadata hosts and
  single-label names.
- **DNS is resolved inside the socket `lookup` hook, and every returned address must be public.**
  The check runs on the exact address the socket connects to, so DNS rebinding is impossible.
  IP-literal hosts are checked directly.
- Blocked ranges:
  - private, loopback, link-local (including `169.254.169.254`), CGNAT, multicast, reserved,
    documentation and benchmarking;
  - Azure WireServer `168.63.129.16`;
  - IPv6 ULA, link-local, site-local and multicast;
  - IPv4-mapped and compatible, NAT64, 6to4 and Teredo embeddings.
- Redirects are followed manually (at most 3) and each hop is re-validated.
- A total deadline of 8 s and a 2 MB cap, which also applies to decompressed gzip, deflate or br
  output. A content-type allow-list is checked before the body is read.

| Error code | HTTP |
| --- | --- |
| `blocked_destination` (blocked host, address or port, or a non-https redirect) | 422 |
| `unsupported_content` | 422 |
| `too_large` | 422 |
| `too_many_redirects` | 422 |
| `timeout` | 504 |
| `fetch_failed` / `upstream_failed` | 502 |
| `not_found` (Greenhouse/Lever) | 404 |
| `rate_limited` (with `Retry-After`) | 429 |
| `internal` (with `requestId` only, no details) | 500 |

### HTTP hardening

- **Response headers** on every response:
  - `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'`
  - `nosniff` and `X-Frame-Options: DENY`
  - `Referrer-Policy: no-referrer`
  - HSTS (2 years)
  - CORP `same-site` and COOP `same-origin`
  - a restrictive `Permissions-Policy`
  - `Cache-Control: no-store`
- **CORS** is an exact-match allowlist (`CORS_ORIGINS`) with `Vary: Origin`. It never reflects
  arbitrary origins.
- **Request ids.** Each request gets an `x-request-id`; a valid inbound id is honoured.
- **Access logs** record a SHA-256 prefix of the uid, never the uid or the token.
- **Health.** `/healthz` reports liveness and `/readyz` returns 503 once shutdown starts.
- **Shutdown.** On SIGTERM the server stops accepting connections, closes idle keep-alives, and
  force-exits after `SHUTDOWN_TIMEOUT_MS`.
- **Timeouts.** Keep-alive 65 s (above Google front-end idle timeouts), headers 66 s, request
  30 s.
- **Startup guard.** The server refuses to start (exit 78) if `ALLOW_EMULATOR_AUTH` is set in
  production.

## Identity per environment

| Environment | Ingest identity | API identity |
| --- | --- | --- |
| Production (Cloud Run) | `GCP_AUTH_MODE=metadata`. A token from the metadata server for `leta-agg-ingest@`, which has **`roles/datastore.user` only**, plus accessor on its own secrets. | `leta-agg-api@` has **no project roles**. It only needs Google's public JWKs and never touches Firestore. |
| Lab (Container Apps) | `GCP_AUTH_MODE=azure-wif`, a three-step chain (below). | Same as production: no Google role is needed. |
| Laptop | `adc-token` with `GOOGLE_OAUTH_ACCESS_TOKEN=$(gcloud auth print-access-token)`, your own short-lived user token. Or the emulator with `none`. | Emulator auth (`ALLOW_EMULATOR_AUTH`, never in production) |
| Local Kubernetes | Emulator with `none`. On GKE, Workload Identity with `metadata`. | — |

The lab's `azure-wif` chain:
1. The managed identity token is requested at `IDENTITY_ENDPOINT` with `X-IDENTITY-HEADER`,
   `resource=AZURE_FEDERATION_AUDIENCE` and `client_id=AZURE_CLIENT_ID`.
2. Google STS exchanges it (RFC 8693) for `GCP_WIF_AUDIENCE`.
3. `iamcredentials generateAccessToken` mints a token for `GCP_SERVICE_ACCOUNT` in the
   **separate lab project**, with the datastore scope.

Each step fails with a message that names the step. Tokens are cached until 5 minutes before
expiry, and concurrent refreshes are de-duplicated. There are no key files in any environment.

## Observability

- **Logs.** One JSON object per line on stdout, with `severity` (`INFO`, `WARNING`, `ERROR`),
  which Cloud Logging maps natively, plus `level`, `message`, `service`, `component`, `version`,
  `runId` and `sourceId`.
  - **Redaction.** Keys matching `authorization|token|secret|password|api_key|app_key|cookie|private_key|credential`
    are replaced with `[redacted]`.
  - **URLs** are logged through `redactUrl`.
- **OTLP.** This is optional, enabled by `OTEL_EXPORTER_OTLP_ENDPOINT` (for example a free Grafana
  Cloud stack, with the auth header in `OTEL_EXPORTER_OTLP_HEADERS`).
  - Log records are batched to `/v1/logs` as OTLP/HTTP JSON, with no SDK dependency.
  - Monotonic **cumulative** counters go to `/v1/metrics`:
    - `ingest_source_runs_total{source,status}`
    - `ingest_job_writes_total{source,op=created|updated|closed}`
    - `http_requests_total{route,status}`
  - Export failures are swallowed, with one rate-limited stderr line. Telemetry can never break a
    run.
- **Data.** `ingest_runs/{runId}` and `sources_health/{sourceId}` give the staff console run
  history and per-source health without any monitoring product.

## Local development

```sh
cd services/aggregator
npm test                                    # 160+ tests, no network, ~2 s
npm run test:coverage                       # lcov in coverage/
node src/ingest.js --once --dry-run --source sam-gov --json   # real upstream, no Firestore, no creds
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_PROJECT_ID=demo-leta node src/ingest.js --once
```

The test suite has a few helpers:
- An in-memory Firestore REST fake (`test/helpers/fake-firestore.js`) covers get, batchGet,
  commit with masks/transforms/preconditions, and collection-group runQuery.
- Connector tests use recorded fixtures through `fakeHttp`.
- `tests/emulator` (lead-owned) covers rules and functions against the real emulators.

## Firestore requirements (owned by the lead)

The service depends on these. They are already present in `firestore.rules` and
`firestore.indexes.json`, and must stay that way:

| Requirement | Why |
| --- | --- |
| `fieldOverrides` for `alerts.active`, `queryScope: COLLECTION_GROUP` | The alerts collection-group equality query fails without it |
| `jobs/{id}`: public read for `status == 'open' && visibility == 'public'`, no client writes | The ingest writes with IAM (rules don't apply). Browsers only read. |
| `ingest_state`, `ingest_runs`, `sources_health`: read for staff `sources.manage`, no client writes | Server-only telemetry |
| `config/aggregator`: read/write for staff `sources.manage` only | Console overrides. Secrets are ignored even if written there. |
| `users/{uid}/alerts`: owner CRUD. `users/{uid}/notifications`: owner read/delete, update `read`/`readAt` only | The ingest creates notifications server-side |
| `entitlements/{uid}`: server (Stripe webhook) writes only | Alerts trust `plan == 'pro'` |

Writes from the service use an OAuth token for a service account with IAM roles, so Security
Rules do not apply to them. Least privilege comes from IAM (`roles/datastore.user` on one SA)
and from the code paths above.
