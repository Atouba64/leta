# Leta aggregator

Zero-dependency Node service with two entry points:

- **Ingest** (`node src/ingest.js --once`). A one-shot run. It pulls IT field-work listings from
  sanctioned public APIs and feeds into Firestore `jobs`, closes listings that disappeared, and
  sends saved-search alerts. It runs as a Cloud Run Job, an Azure Container Apps Job or a k8s
  CronJob.
- **API** (`node src/server.js`). Serves `POST /v1/import/url`: a signed-in client pastes a job
  URL and gets back draft jobs. Also serves `GET /healthz` and `GET /readyz`.

Product rule: listings come only from official APIs/feeds whose terms allow it. Login-walled
platforms (Field Nation, WorkMarket, …) are **never fetched**. The import API answers 422
`login_walled` without making a single request.

More detail:
- [docs/platform/aggregator-service.md](../../docs/platform/aggregator-service.md): design,
  connector contract, adding a connector.
- [docs/platform/runbook.md](../../docs/platform/runbook.md): operations.

## Layout

```text
src/
  ingest.js            CLI: --once [--source id]… [--dry-run] [--force] [--json]
  server.js            HTTP server (graceful SIGTERM, keep-alive tuned for Cloud Run)
  cli.js               `sources` (resolved, masked config) / `ingest` / `serve`
  config.js            every env var, validated, in one place
  core.js              the ONLY import point into packages/core (schema, registry, importers…)
  ingest/              runner (diffing, write cap, closures, health) + config resolution
  connectors/          sam, greenhouse, lever, adzuna, rss (+ common contract)
  firestore/           Firestore REST v1 client (batchGet, commit, runQuery) + value codec
  auth/                token providers (metadata, azure-wif, adc-token, none) + Firebase ID-token verifier
  alerts/              saved-search matching → users/{uid}/notifications + Resend digest e-mail
  importer/            URL import (Greenhouse/Lever APIs, JSON-LD JobPosting via SSRF-safe fetch)
  net/safe-fetch.js    SSRF-hardened HTTPS fetch (DNS pinned in the socket lookup, private ranges blocked)
  feeds/               XML/RSS/Atom/RDF parser (no DTD/XXE), streaming CSV parser
  otel.js, log.js      OTLP/HTTP JSON exporter (no SDK), JSON logs with secret redaction
test/                  node:test suites + fixtures (no network)
```

## Run it

Needs Node 22+. There is no `npm install` because there are no dependencies.

```sh
cd services/aggregator
npm test                         # 160+ tests, ~2 s, no network
npm run test:coverage            # + coverage/lcov.info

# What would ingest do? Real upstream fetches, NO Firestore access, no credentials needed:
npm run ingest:dry -- --source ats-greenhouse
GREENHOUSE_BOARDS=gitlab node src/ingest.js --once --dry-run --source ats-greenhouse --json
node src/ingest.js --once --dry-run --source sam-gov --json   # SAM CSV path, no key (~240 MB download)

# Show each source's resolved config (secrets masked):
npm run sources
```

**Against the Firestore emulator.** No credentials are involved.

```sh
firebase emulators:start --only firestore --project demo-leta          # or the java jar directly
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_PROJECT_ID=demo-leta \
  node src/ingest.js --once --source ats-greenhouse
```

**Against a real project from a laptop.** This uses your own short-lived user token; there are no key files.

```sh
GCP_AUTH_MODE=adc-token GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)" \
  FIREBASE_PROJECT_ID=<project> node src/ingest.js --once --source rss-feeds
```

**API locally:**

```sh
FIREBASE_PROJECT_ID=demo-leta FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 ALLOW_EMULATOR_AUTH=true npm start
curl -s localhost:8080/healthz
curl -s -X POST localhost:8080/v1/import/url -H "authorization: Bearer $ID_TOKEN" \
  -H 'content-type: application/json' -d '{"url":"https://boards.greenhouse.io/acme/jobs/123"}'
```

**Container.** Build from the repo root: the image includes `packages/core`, and the build stage runs the tests.

```sh
docker build -f services/aggregator/Dockerfile -t leta-aggregator:local .
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges -p 8080:8080 leta-aggregator:local
docker run --rm --read-only leta-aggregator:local src/ingest.js --once --dry-run --source ats-greenhouse
```

Exit codes for `ingest.js`:

| Code | Meaning |
| --- | --- |
| 0 | ok, partial or idle |
| 1 | every attempted source failed |
| 2 | usage error |
| 3 | fatal: config or credentials |

## Configuration

Every variable is listed with its default in [`.env.example`](.env.example). Each connector
field resolves in this order:

1. Firestore `config/aggregator` → `sources.<sourceId>.<field>` (staff-editable).
2. Environment variables.
3. The registry default (`packages/core/src/registry.core.js`).

Secrets come **only** from the environment. They are never read from Firestore.

| Source | Connector | Needs | Notes |
| --- | --- | --- | --- |
| `sam-gov` | `sam` | nothing (CSV) / `SAM_API_KEY` (API) | One unfiltered window query per run, filtered locally by NAICS/PSC/state. The key **expires every 90 days**: set `SAM_API_KEY_ISSUED_AT` and you get warnings from day 75 and day 85. An empty-body 404 on the first call means an auth failure, and the run fails closed. |
| `ats-greenhouse` | `greenhouse` | `GREENHOUSE_BOARDS` | Public Job Board API, snapshot semantics. |
| `ats-lever` | `lever` | `LEVER_COMPANIES` | Public Postings API (`eu:` prefix for the EU region). |
| `adzuna` | `adzuna` | `ADZUNA_APP_ID` + `ADZUNA_APP_KEY` | Inert without both. Requires an Adzuna **commercial licence** and the "Jobs by Adzuna" attribution logo (**≥ 116×23 px**) wherever results are shown. |
| `rss-feeds` | `rss` | `RSS_FEEDS` | https-only RSS 2.0 / Atom / RDF, fetched through the SSRF-safe client. |

## Firestore footprint

| Path | Written by | Purpose |
| --- | --- | --- |
| `jobs/{id}` | ingest | Listings. Staff-owned fields (`featured`, `featuredUntil`, `visibility`) are never overwritten. |
| `ingest_state/{sourceId}` | ingest | Hash map used for diffing, closed set, request budget, connector cursor. |
| `sources_health/{sourceId}` | ingest | Last status, counts, warnings, consecutive failures (for the staff console). |
| `ingest_runs/{runId}` | ingest | Run summary. |
| `users/{uid}/notifications/{runId-alertId}` | ingest (alerts) | Saved-search matches. |
| `config/aggregator` | staff | Connector overrides. Read-only for the service. |

Writes are capped per run (`INGEST_MAX_WRITES_PER_RUN`, default 300) and fair-shared across
sources. Unchanged listings cost no writes, and anything over the cap is deferred to the next
run, never dropped.
