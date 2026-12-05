# Aggregator runbook

Operational procedures for `services/aggregator`. Design: [aggregator-service.md](aggregator-service.md).
Infrastructure: [infrastructure.md](infrastructure.md). Pipeline: [ci-cd.md](ci-cd.md).

| | Production | Lab |
| --- | --- | --- |
| Platform | Cloud Run | Azure Container Apps |
| Project / RG | `leta-e7d8d`, region `us-east1` | `rg-leta-lab` (separate GCP lab project for Firestore) |
| API | service `leta-aggregator-api` | Container App `leta-aggregator-api` |
| Ingest | job `leta-aggregator-ingest` + Scheduler job `leta-aggregator-ingest` (`17 * * * *` UTC) | ACA Job `leta-aggregator-ingest` (cron `17 * * * *`) |
| Image | `us-east1-docker.pkg.dev/leta-e7d8d/leta/leta-aggregator` (copied from GHCR by digest) | `ghcr.io/atouba64/leta-aggregator` |
| Runtime SAs | `leta-agg-api@` (no roles), `leta-agg-ingest@` (`roles/datastore.user`), `leta-agg-scheduler@` | managed identity `id-leta-lab-aggregator` → `leta-lab-ingest@<lab project>` |

The commands below assume this setup:

```sh
gcloud config set project leta-e7d8d
gcloud config set run/region us-east1
```

## Quick reference: where to look

| Question | Look here |
| --- | --- |
| Did the last runs work? | Firestore `ingest_runs` (newest `runId` first; ids are `YYYYMMDDTHHMMSSZ-xxxxxx`), or `gcloud run jobs executions list --job leta-aggregator-ingest --limit 10` |
| Is a source healthy? | `sources_health/{sourceId}`: `lastStatus`, `lastError`, `consecutiveFailures`, `warnings`, `requestsToday`, `activeJobs` (staff console → Sources) |
| Ingest logs | Logs Explorer: `resource.type="cloud_run_job" resource.labels.job_name="leta-aggregator-ingest"` |
| Only problems | add `severity>=WARNING` |
| One source | add `jsonPayload.sourceId="sam-gov"` |
| One run | add `jsonPayload.runId="<runId>"` |
| SAM key age | `jsonPayload.samKeyAgeLevel=("warn" OR "critical")` |
| API logs | `resource.type="cloud_run_revision" resource.labels.service_name="leta-aggregator-api"` (access logs: `jsonPayload.message="http request"`, with `status`, `route`, `outcome`, `requestId`) |
| Spend | Billing → Budgets & alerts (`leta-e7d8d monthly`, $1/$5/$10), Billing → Reports filtered by service |
| Deploys | GitHub Actions → CD runs; `gcloud run revisions list --service leta-aggregator-api` |

From a terminal:

```sh
gcloud logging read 'resource.type="cloud_run_job" AND resource.labels.job_name="leta-aggregator-ingest" AND severity>=WARNING' \
  --freshness=1d --limit=50 --format='value(timestamp,severity,jsonPayload.sourceId,jsonPayload.message)'
```

## Run ingest by hand

```sh
# Normal run (same as the scheduler), wait for the result:
gcloud run jobs execute leta-aggregator-ingest --wait

# One source, ignoring its minIntervalMinutes:
gcloud run jobs execute leta-aggregator-ingest --wait --args=src/ingest.js,--once,--source,sam-gov,--force

# Dry run in production (fetch + diff, no writes) with the summary in the logs:
gcloud run jobs execute leta-aggregator-ingest --wait --args=src/ingest.js,--once,--dry-run,--json,--source,ats-greenhouse
```

`--args` replaces the container args for that one execution. It needs
`run.jobs.runWithOverrides`, which `roles/run.developer` and Owner have. Exit code 1 means every
attempted source failed; exit code 3 means a fatal problem such as credentials. See
[Ingest failures](#ingest-failures).

## Ingest failures

Start with `sources_health/{sourceId}` and the latest `ingest_runs` doc, then the logs for that
`runId`.

| Symptom | Meaning | Action |
| --- | --- | --- |
| Source `lastStatus: failed`, `consecutiveFailures` rising | Upstream error, bad config or auth (see `lastError`). Other sources still ran. | Fix config in `config/aggregator` or env, or wait out the upstream. One failing source never blocks others. |
| Execution failed, exit 3, log `ingest failed` | Fatal before any source ran: credentials, or `ingest_state` unreadable | See the credential rows below |
| Run `partial`, warning `write cap reached: N writes deferred` | More changes than the 300-write cap (normal after a backfill or a new source) | Nothing. Deferred work is redone next run, oldest-run source first. If it persists for days, raise `INGEST_MAX_WRITES_PER_RUN` carefully (free quota is 20k writes/day). |
| `some job writes failed`, Firestore `429` / `RESOURCE_EXHAUSTED` | Daily Firestore free quota spent (shared with the web app) | Writes that failed are not recorded in state, so nothing is lost. The quota resets at midnight Pacific. Find the writer (app or ingest) before raising anything. |
| `No Google credentials configured` | `GCP_AUTH_MODE=auto` found nothing (not on Cloud Run, no token) | Production sets `GCP_AUTH_MODE=metadata`; locally use `adc-token` or the emulator |
| `metadata server token request failed` | Not running on Cloud Run/GCE, or the metadata server is unreachable | Check `GCP_AUTH_MODE` matches the platform |
| Firestore `403 PERMISSION_DENIED` | The job runs as the wrong SA, or `leta-agg-ingest` lost `roles/datastore.user`, or `FIREBASE_PROJECT_ID` is wrong | `gcloud run jobs describe leta-aggregator-ingest --format='value(spec.template.spec.template.spec.serviceAccountName)'`; re-apply OpenTofu |
| `azure-wif: managed identity token request failed` / `STS token exchange failed` / `generateAccessToken failed` (lab) | The step named failed: MI not attached; audience/issuer/condition mismatch; SA binding missing | Compare the job env with `tofu output` in `infra/terraform/azure-lab` |
| Warning `empty result with existing jobs: closures skipped (mass-close guard)` | A snapshot source returned 0 items while it had more than 3 jobs | Check the board token/company slug still exists and the upstream is up. Nothing was closed. |
| Warning `incomplete fetch: snapshot closures skipped this run` | A board/page failed or was truncated | Transient. Closures resume on the next complete run. |
| `notModified: true` on `sam-gov` | The SAM CSV hasn't changed since the last download (HTTP 304) | Normal. Only past-deadline notices close. |
| `SAM CSV header not recognized` | GSA changed the extract format | Update `mapSamCsvRow` / the header check in `src/connectors/sam.js` |
| `SAM.gov rejected the API key (HTTP 404, empty body)` | Expired/invalid key; the run failed closed | [Rotate the key](#samgov-api-key-rotation). Until then set `SAM_MODE=csv` (or remove the key); the CSV path needs no key. |
| `daily request budget exhausted` / `quota exhausted mid-run` | SAM personal keys get ~10 requests/day | Expected. The window continues next run. |
| `INGEST_TIMEOUT_MS exceeded`, sources `aborted` | The run hit 780 s (`INGEST_TIMEOUT_MS=780000`), set 2 minutes under the 900 s task timeout so state is saved | Find the slow source (`durationMs` per source in `ingest_runs`); per-source limit is `INGEST_CONNECTOR_TIMEOUT_MS` (5 min). If Cloud Run killed the task (no summary written), lower `INGEST_TIMEOUT_MS` or raise `ingest_timeout_seconds`. |
| `config/aggregator unreadable` | Missing doc or permission | Runs continue on env + registry defaults |

The Cloud Run job has `max_retries = 0` on purpose. The next scheduled run picks up where this
one stopped, and retries would spend upstream request budgets.

## SAM.gov API key rotation

SAM.gov public API keys **expire every 90 days**. The key belongs to one person's SAM.gov
account, so don't share it. Without a key, SAM ingest keeps working from the nightly CSV extract.
You only lose intra-day freshness.

**Alerts.** Set `SAM_API_KEY_ISSUED_AT` on every rotation. From then on, each run checks the key's
age:

| Key age | What happens |
| --- | --- |
| Day 75 and later | `WARNING` log with `samKeyAgeLevel="warn"`. The warning text appears in `sources_health/sam-gov.warnings`. |
| Day 85 and later | `ERROR` log with `samKeyAgeLevel="critical"` |
| Optional e-mail | Set `enable_sam_key_alert = true` in OpenTofu to create a log-based alert policy that e-mails `alert_emails` at most once a day. Check Cloud Monitoring alerting pricing first. |

**Expired key symptom.** The first API call returns **HTTP 404 with an empty body**, not a 401.
The connector treats that as an auth failure and fails closed. The error never contains the key.

Steps:

1. Sign in to sam.gov with Login.gov. Open **Account Details**
   (`https://sam.gov/workspace/profile/account-details`), go to **Public API Key**, choose
   regenerate, and enter the e-mailed one-time code to reveal the new key.
2. Add it as a new secret version without echoing it or writing it to shell history:
   ```sh
   read -rs KEY && printf %s "$KEY" | gcloud secrets versions add sam-api-key --data-file=- --project leta-e7d8d; unset KEY
   ```
   The job reads `latest` when each execution starts, so the next run uses the new key. No
   redeploy is needed.
3. Record the issue date:
   - **Durable.** Set `SAM_API_KEY_ISSUED_AT = "YYYY-MM-DD"` inside `ingest_env` in the
     `GCP_TFVARS` GitHub variable (or your local `terraform.tfvars`), then apply. The apply is
     `infra.yml` → `apply`, or `tofu apply`.
   - **Immediate.** Run
     `gcloud run jobs update leta-aggregator-ingest --update-env-vars SAM_API_KEY_ISSUED_AT=YYYY-MM-DD`.
     The next OpenTofu apply reverts this unless you also do the durable step.
4. Verify:
   ```sh
   gcloud run jobs execute leta-aggregator-ingest --wait --args=src/ingest.js,--once,--source,sam-gov,--force
   ```
   Then check that `sources_health/sam-gov` shows `lastStatus: ok` and no key-age warning.
5. Retire old versions. Disabled versions still count toward the 6 free active versions, so
   destroy them once the new key works:
   ```sh
   gcloud secrets versions list sam-api-key --project leta-e7d8d
   gcloud secrets versions disable <old> --secret sam-api-key --project leta-e7d8d
   gcloud secrets versions destroy <old> --secret sam-api-key --project leta-e7d8d
   ```

## Wiring a secret for the first time

A Cloud Run execution or revision **fails** if it references a secret with no versions. Always
add the version first, then wire the secret.

```sh
read -rs V && printf %s "$V" | gcloud secrets versions add resend-api-key --data-file=- --project leta-e7d8d; unset V
```

Then add the env var name to `wired_secrets` (or to `api_wired_secrets` for
`OTEL_EXPORTER_OTLP_HEADERS` on the API) and apply OpenTofu. The available secrets are:

| Secret | Env var |
| --- | --- |
| `sam-api-key` | `SAM_API_KEY` |
| `adzuna-app-id` | `ADZUNA_APP_ID` |
| `adzuna-app-key` | `ADZUNA_APP_KEY` |
| `resend-api-key` | `RESEND_API_KEY` |
| `otel-exporter-otlp-headers` | `OTEL_EXPORTER_OTLP_HEADERS` |

Adzuna stays inert until both of its secrets are wired. Do not enable it without the commercial
licence and the "Jobs by Adzuna" attribution in the UI.

## Rotating Resend, Adzuna and OTEL secrets

1. Add a new version, as above.
2. Pick up the new value:
   - The **job** uses it on the next execution.
   - The **API** only reads secrets when an instance starts. To force fresh instances now:
     ```sh
     gcloud run services update leta-aggregator-api --update-env-vars SECRETS_ROTATED_AT="$(date -u +%FT%TZ)"
     ```
     The next OpenTofu apply removes this marker variable, which is harmless.
3. Revoke the old credential at the provider (Resend dashboard, Adzuna developer portal, Grafana
   Cloud access policies).
4. Destroy the old secret version.

## Disabling or pausing a source

| Scope | How |
| --- | --- |
| One source | In Firestore `config/aggregator`, set `sources.<sourceId>.enabled = false` (staff console → Sources). Takes effect on the next run; its jobs stay as they are. |
| One source, to a slower cadence | Set `sources.<sourceId>.minIntervalMinutes`. |
| All ingest | `gcloud scheduler jobs pause leta-aggregator-ingest --location us-east1` (resume with `resume`). Durable: `ingest_paused = true` in OpenTofu. |
| The API | Set `api_public = false` and apply. Or, in an emergency: `gcloud run services remove-iam-policy-binding leta-aggregator-api --member=allUsers --role=roles/run.invoker` |

## Rollback

Artifact Registry keeps the 5 most recent image versions, and GHCR keeps every `sha-*` tag.

```sh
# Find a previous digest
gcloud artifacts docker images list us-east1-docker.pkg.dev/leta-e7d8d/leta/leta-aggregator --include-tags \
  --sort-by=~UPDATE_TIME --limit=10
```

1. **Preferred.** In GitHub Actions, open **CD**, choose **Run workflow**, set `digest = sha256:…`
   and `targets = cloud-run`. The workflow re-verifies the signature, then rolls both the service
   and the job.
2. **Fast, API only.** Shift traffic to an earlier revision:
   ```sh
   gcloud run revisions list --service leta-aggregator-api
   gcloud run services update-traffic leta-aggregator-api --to-revisions <revision>=100
   ```
   Traffic is then **pinned**. Later deploys won't receive traffic until you run
   `gcloud run services update-traffic leta-aggregator-api --to-latest`.
3. **Job only.** Point the job at an older digest:
   ```sh
   gcloud run jobs update leta-aggregator-ingest \
     --image us-east1-docker.pkg.dev/leta-e7d8d/leta/leta-aggregator@sha256:…
   ```

An image rollback never rolls back Firestore data. Ingest is idempotent by content hash, so the
next run reconciles.

## Verifying an image

Signatures and attestations live in GHCR. The Artifact Registry copy has the same digest, so
verify against the GHCR name:

```sh
cosign verify ghcr.io/atouba64/leta-aggregator@sha256:<digest> \
  --certificate-identity https://github.com/Atouba64/leta/.github/workflows/ci.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
cosign verify-attestation --type cyclonedx ghcr.io/atouba64/leta-aggregator@sha256:<digest> \
  --certificate-identity https://github.com/Atouba64/leta/.github/workflows/ci.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com > /dev/null
gh attestation verify oci://ghcr.io/atouba64/leta-aggregator@sha256:<digest> --repo Atouba64/leta
```

## Budget alert received

The budget only alerts; it never stops spending. Check the most likely sources in this order:

| Check | Command or place |
| --- | --- |
| Which service costs money | Billing → Reports, group by SKU, current month |
| API instance count and request spike | Cloud Run → `leta-aggregator-api` → Metrics (instance count, request count by status). `max_instance_count` (2) caps it. Lower it, or set `api_public = false`, if abused. |
| Job executions (one per hour expected) | `gcloud run jobs executions list --job leta-aggregator-ingest --limit 50` — look for long durations or a schedule changed by hand (`gcloud scheduler jobs describe leta-aggregator-ingest --location us-east1`) |
| Artifact Registry storage (0.5 GB free) | `gcloud artifacts repositories describe leta --location us-east1 --format='value(sizeBytes)'`. The cleanup policy keeps 5 versions and deletes the rest after 7 days. |
| Secret Manager versions (6 active free) | `gcloud secrets versions list <secret> --filter='state!=DESTROYED'` for each secret |
| Firestore | Firestore → Usage. Reads and writes over the free quota are billed on Blaze. |
| Cloud Monitoring / Logging | Log volume above the free allotment; a noisy `LOG_LEVEL=debug` left on |

## Revoking federation in an emergency

Use this if GitHub, a workflow or an Azure identity is suspected compromised. Each step takes
effect within minutes. Afterwards, change the IaC to match (or re-apply once it's resolved),
because the next OpenTofu apply re-enables whatever it manages.

| Trust | Revoke |
| --- | --- |
| GitHub → GCP production (all deployers) | `gcloud iam workload-identity-pools providers update-oidc github-actions --workload-identity-pool github --location global --project leta-e7d8d --disabled` |
| GitHub → GCP, one SA only | `gcloud iam service-accounts remove-iam-policy-binding gha-run-deployer@leta-e7d8d.iam.gserviceaccount.com --role roles/iam.workloadIdentityUser --member "principal://iam.googleapis.com/projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github/subject/repo:Atouba64/leta:environment:production"` (same for `gha-firebase-deployer`, `gha-infra`) |
| Azure lab → GCP lab project | `gcloud iam workload-identity-pools providers update-oidc aca --workload-identity-pool azure-lab --location global --project <lab-project> --disabled` |
| GitHub → Azure lab | `az ad app federated-credential list --id <deployer appId>`, then `az ad app federated-credential delete --id <deployer appId> --federated-credential-id <id>` (app `leta-lab-github-deployer`) |
| Everything in GitHub at once | Repo → Settings → Environments → `production` / `lab`: add a required reviewer or delete the environment. Settings → Actions: disable workflows. |

Then review Cloud Audit Logs:
`protoPayload.authenticationInfo.principalSubject:"repo:Atouba64/leta"`.

There are no keys to rotate. Every token issued before revocation expires within its
lifetime: 15 minutes for the CD deployer, about 1 hour by default.

## Azure lab operations

```sh
RG=rg-leta-lab
az containerapp logs show -n leta-aggregator-api -g $RG --follow          # live console logs (no history: logs destination is none)
az containerapp job start -n leta-aggregator-ingest -g $RG                 # run ingest now
az containerapp job execution list -n leta-aggregator-ingest -g $RG -o table
az containerapp job logs show -n leta-aggregator-ingest -g $RG --container ingest --follow   # while an execution runs
az containerapp revision list -n leta-aggregator-api -g $RG -o table
```

- **No log history.** The environment's logs destination is `none`, so only live streams exist.
  For history, temporarily switch OpenTofu `logs_destination` to `azure-monitor` (or Bicep
  `logsDestination`). The first 5 GB/month are free.
- **Secrets.** Key Vault secrets are read when a revision or execution starts. Add the secret
  first, then add it to the `key_vault_secrets` map (OpenTofu) or `keyVaultSecrets` (Bicep). A
  reference to a missing secret fails the revision.
- **Teardown.** Run `tofu destroy` in `infra/terraform/azure-lab`, or
  `az group delete -n rg-leta-lab`. The Key Vault has purge protection, so it stays soft-deleted
  for 7 days and its name stays reserved. OpenTofu uses a random suffix, so a re-apply doesn't
  collide. To reuse the Bicep name inside that window, run `az keyvault recover`. The GCP lab WIF
  pool id is also reserved for 30 days after deletion.

## Reproducing locally with the Firestore emulator

```sh
# repo root: start the emulator (UI on http://localhost:4000)
npm run firebase -- emulators:start --only firestore --project demo-leta

# another shell
cd services/aggregator
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_PROJECT_ID=demo-leta \
  node src/ingest.js --once --source ats-greenhouse --json
```

Copy a source's config into the emulator's `config/aggregator` to reproduce a production issue.
Real tokens are not needed, and `demo-*` projects can never reach production. To replay without
any Firestore at all, use `--dry-run`.
