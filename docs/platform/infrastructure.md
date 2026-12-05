# Infrastructure

The aggregator ([aggregator-service.md](aggregator-service.md)) runs in two places from one
container image:

| | **Production** | **Lab** (optional) |
| --- | --- | --- |
| Where | GCP project `leta-e7d8d`, `us-east1` | Azure subscription of your choice, `eastus2`, plus a **separate** GCP lab project |
| Runtime | Cloud Run service `leta-aggregator-api` + Cloud Run Job `leta-aggregator-ingest` + 1 Cloud Scheduler job | Container App `leta-aggregator-api` + Container Apps Job `leta-aggregator-ingest` (Consumption only) |
| Firestore access | Native ADC (metadata server) as `leta-agg-ingest`, which has only `roles/datastore.user` | Managed identity → Entra token → Google STS → impersonate `leta-lab-ingest` (`GCP_AUTH_MODE=azure-wif`) |
| Registry | Artifact Registry `us-east1-docker.pkg.dev/leta-e7d8d/leta/leta-aggregator` (copied from GHCR by digest) | Public GHCR image, pulled anonymously (no ACR) |
| Secrets | Secret Manager (`sam-api-key`, `adzuna-app-id`, `adzuna-app-key`, `resend-api-key`, `otel-exporter-otlp-headers`) | Key Vault Standard (same names), referenced by the app/job |
| IaC | `infra/terraform/gcp` (OpenTofu) | `infra/terraform/azure-lab` (OpenTofu, canonical), `infra/bicep` (Bicep mirror) |
| Deploy | `.github/workflows/cd.yml` → `cloud-run` job (GitHub OIDC → GCP WIF) | `cd.yml` → `azure-lab` job (GitHub OIDC → Entra federated credential) |
| Budget | Alerts at **$1 / $5 / $10** per month (plus forecast) | **$1** per month |
| Expected cost | **$0** (free tiers) | **$0** if it stays at Consumption + scale-to-zero + logs `none` |

A third, local target exists for practice: a Helm chart for kind/k3d with Argo CD. See
[local-kubernetes.md](local-kubernetes.md).

## Why production is Cloud Run and Azure is a lab

The full comparison, with sources, is in
[docs/research/infrastructure-costs-2026-12.md](../research/infrastructure-costs-2026-12.md).
The short version:

- **Same failure domain as the data.** Firestore lives in `leta-e7d8d`. A Cloud Run Job in the
  same project gets credentials from the metadata server. There is no cross-cloud token hop
  that can break, and no federation to keep alive.
- **More free tier.** Cloud Run Jobs have their **own** free tier (240k vCPU-s / 450k GiB-s per
  month), separate from the request-based tier the API and the ~14 Cloud Functions v2 share
  (180k vCPU-s / 360k GiB-s / 2M requests). An hourly 1-vCPU ingest of about a minute uses
  roughly 43k vCPU-s, which is under 20% of the Jobs tier.
- **No surprise meters.** On Azure Container Apps, private endpoints, planned-maintenance windows
  and Dedicated profiles carry a $0.10/hour management meter (about $73/month) since 2026-09-01.
  Log Analytics costs money after 5 GB. The lab avoids all of them, but one portal click can
  bring them back.
- **Azure is still worth learning.** The lab exercises managed identity, Entra app roles,
  workload identity federation in both directions, Key Vault references, Container Apps Jobs,
  Cost Management budgets, Bicep and OpenTofu. Point it at a **separate GCP project**, never at
  `leta-e7d8d`. A lab mistake must not touch production data.

## Production (GCP)

```text
                     ┌──────────────── project leta-e7d8d, us-east1 ────────────────┐
 browser ──HTTPS──▶  │ Cloud Run service leta-aggregator-api (min 0, max 2, 1 vCPU, │
 (Firebase ID token) │   512Mi, request billing) runs as leta-agg-api (NO roles)     │
                     │                                                               │
 Cloud Scheduler ──▶ │ Cloud Run job leta-aggregator-ingest (1 task, 900 s, 0 retry) │
 "17 * * * *" UTC    │   runs as leta-agg-ingest ──ADC──▶ Firestore (default)        │
 as leta-agg-        │   secrets: Secret Manager → env (only when wired)            │
 scheduler           │                                                               │
                     │ Artifact Registry "leta" (immutable tags, keep 5, 7-day TTL)  │
                     └───────────────────────────────────────────────────────────────┘
 GitHub Actions (environment: production) ──OIDC──▶ WIF pool "github" ──▶ gha-run-deployer
                                                                       └─▶ gha-firebase-deployer
```

What `infra/terraform/gcp` manages:

| File | Resources |
| --- | --- |
| `main.tf` | Required APIs (never disabled on destroy). Artifact Registry with cleanup policies: keep the 5 newest, delete untagged after 1 day, delete anything older than 7 days, vulnerability scanning off because CI scans with Trivy. Runtime SAs. `roles/datastore.user` for the ingest SA. Secret Manager **containers only**, with per-secret accessor bindings. |
| `run.tf` | The API service, with a public invoker because auth happens in-app. The ingest job. The scheduler and its `run.invoker` on that single job. CD owns the image (`ignore_changes`). |
| `github.tf` | WIF pool `github` and provider `github-actions`. The provider only accepts this repository, this numeric owner id, and subjects `repo:Atouba64/leta:environment:production` (plus `:infra` when enabled). Also creates the deployer SAs, each with resource-scoped roles. |
| `budget.tf` | A monthly budget with $1/$5/$10 actual-spend thresholds and a 100 % forecast threshold, plus e-mail channels. An optional log-based alert for SAM key age. |

### Identities

| Service account | Roles | Used by |
| --- | --- | --- |
| `leta-agg-api` | **none** (plus accessor on the OTLP-headers secret if you wire it) | API revisions. JWKs are public, and the API never touches Firestore. |
| `leta-agg-ingest` | `roles/datastore.user`; `secretAccessor` on its 5 secrets | Ingest job |
| `leta-agg-scheduler` | `roles/run.invoker` on the ingest job only | Cloud Scheduler |
| `gha-run-deployer` | `artifactregistry.writer` on the `leta` repo; `run.developer` on the service and the job; `iam.serviceAccountUser` on the two runtime SAs | `cd.yml` → `cloud-run` |
| `gha-firebase-deployer` | `firebaserules.admin`, `datastore.indexAdmin`, `cloudfunctions.developer`, `cloudscheduler.admin`, `eventarc.developer`, `serviceUsageConsumer`, `firebase.viewer`; actAs on the functions runtime SA | `cd.yml` → `firebase` (opt-in) |
| `gha-infra` (optional) | the admin roles in `var.github_infra_roles`; actAs on the three runtime SAs; objectAdmin on the state bucket | `infra.yml` → `gcp` |

No service-account keys exist anywhere. Humans use `gcloud auth application-default login`.
CI uses OIDC.

## Lab (Azure Container Apps)

```text
 ┌──────────── Azure: rg-leta-lab (eastus2) ─────────────┐        ┌──── GCP LAB project ────┐
 │ id-leta-lab-aggregator (user-assigned identity)       │        │ WIF pool azure-lab /    │
 │   ├─ Key Vault Secrets User on kv-leta-lab-xxxxx      │        │   provider aca          │
 │   └─ app role Federation.Invoke on Entra app          │ token  │ (iss sts.windows.net/   │
 │      "leta-lab-gcp-federation" (api://<appId>, v1)    │ ─────▶ │  <tenant>/, aud api://… │
 │ cae-leta-lab: Consumption only, logs destination none │  STS   │  sub = identity's       │
 │ leta-aggregator-api   (0.25 vCPU / 0.5Gi, 0→2)        │        │  principal id)          │
 │ leta-aggregator-ingest (cron 17 * * * *, 900 s)       │        │ leta-lab-ingest SA:     │
 │ budget-leta-lab: $1/month                             │        │  datastore.user (lab)   │
 └───────────────────────────────────────────────────────┘        └─────────────────────────┘
 GitHub Actions (environment: lab) ──OIDC──▶ Entra app "leta-lab-github-deployer"
   (federated credential repo:Atouba64/leta:environment:lab; custom role limited to rg-leta-lab:
    update the app + job image, nothing else)
```

The token chain in the service (`src/auth/tokens.js`, `azure-wif` mode):

1. `GET $IDENTITY_ENDPOINT?api-version=2019-08-01&resource=api://<appId>&client_id=<uami>` with
   `X-IDENTITY-HEADER`. This returns an Entra v1 token: `iss` is `https://sts.windows.net/<tenant>/`
   and `sub` is the identity's object id. Entra issues it only because the identity holds the
   app role, and role assignment is required.
2. `POST https://sts.googleapis.com/v1/token`, an RFC 8693 token exchange with audience
   `//iam.googleapis.com/projects/<lab number>/locations/global/workloadIdentityPools/azure-lab/providers/aca`.
3. `POST iamcredentials …/leta-lab-ingest@…:generateAccessToken` with scope `datastore` and a
   1-hour lifetime.

Lab guard rails:

- Consumption profile only, no VNet, no private endpoint, no planned-maintenance window, and no
  Log Analytics. Live logs still work with `az containerapp logs show --follow`.
- The Key Vault is public-network with RBAC. A billed private endpoint is the only alternative
  for a Consumption environment. That is skipped in Checkov and Trivy inline, with the reason.
- The $1 budget **alerts only**. Tear the lab down when you are done: run `tofu destroy`, and
  note that the Key Vault stays soft-deleted for 7 days with purge protection on.

`infra/bicep` deploys the same Azure resources, except the Entra apps and the GCP side, which
are Terraform-only. Deploy **either** OpenTofu **or** Bicep into a subscription, never both.
See [infra/bicep/README.md](../../infra/bicep/README.md).

## Bootstrap order (first time)

Production:

1. `gcloud auth login && gcloud auth application-default login`. You need Owner on
   `leta-e7d8d`, plus Billing Account Costs Manager (or higher) on the billing account for the
   budget.
2. Run `infra/scripts/bootstrap-tfstate-gcs.sh` to create `gs://leta-e7d8d-tfstate`
   (us-east1, versioned, UBLA, public access prevention).
3. Copy the examples, then plan and apply:

   ```sh
   cd infra/terraform/gcp
   cp backend.hcl.example backend.hcl
   cp terraform.tfvars.example terraform.tfvars   # set billing_account_id, alert_emails
   tofu init -backend-config=backend.hcl
   tofu plan -out tfplan && tofu apply tfplan
   ```

   The first apply deploys Google's sample images. CD replaces them.
4. Copy the outputs into GitHub **repository variables**. See [ci-cd.md](ci-cd.md#github-configuration).
   Create the `production` environment with required reviewers and a "main only" branch rule.
5. Push to `main`. CI builds, scans, signs and pushes to GHCR, then CD verifies the image, copies
   it to Artifact Registry and rolls the service and the job.
6. Optional secrets. Add a version first:
   `printf %s "$VALUE" | gcloud secrets versions add sam-api-key --data-file=- --project leta-e7d8d`.
   Then add the env var name to `wired_secrets` and apply. A Cloud Run revision referencing a
   secret with no versions fails to deploy, which is why wiring is a separate step.
7. Manual console step: set a **Cloud Run spend cap** for `leta-e7d8d` under
   Billing → Budgets & alerts → spend caps (GA 2026-10). Budgets only notify. A spend cap pauses
   new Cloud Run requests once reached, but overages already incurred are still billed. Firestore
   and Scheduler are not covered. There is no Terraform resource for it yet.

Lab:

1. `az login`, and `gcloud auth application-default login` with access to the **lab** GCP project.
2. Run `infra/scripts/bootstrap-tfstate-azure.sh` to create `rg-leta-tfstate` and the storage
   account (Entra-only auth, versioning, soft delete, lock).
3. In `infra/terraform/azure-lab`, set up `backend.hcl` and `terraform.tfvars` from the examples
   (`gcp_lab_project_id` must not be `leta-e7d8d`), then run `tofu init`, `tofu plan` and
   `tofu apply`.
4. Set the GitHub variables `AZURE_CLIENT_ID` (output `github_deployer_client_id`),
   `AZURE_TENANT_ID` and `AZURE_SUBSCRIPTION_ID`. Create the `lab` environment. Make the GHCR
   package **public** once, under Package settings → Visibility.

## Costs and free-tier math

| Item | Free allowance | Our usage (defaults) |
| --- | --- | --- |
| Cloud Run Jobs | 240k vCPU-s, 450k GiB-s / month | Hourly × ~60 s × 1 vCPU ≈ 43k vCPU-s (≈18 %); 512Mi ≈ 22k GiB-s |
| Cloud Run request-based | 180k vCPU-s, 360k GiB-s, 2M requests (shared with Functions v2) | The API bills only while serving; ~20k requests/month is a rounding error |
| Cloud Scheduler | 3 jobs per billing account | 1 |
| Artifact Registry | 0.5 GB | ≤ 5 versions of a ~60 MB compressed image; shared base layers |
| Secret Manager | 6 active versions, 10k accesses | 5 secrets × 1 version; a few accesses per execution |
| Firestore (Spark-equivalent free quota) | 50k reads, 20k writes, 20k deletes / day | Writes are capped at 300 per run, and unchanged listings cost 0 writes |
| Cloud Logging | 50 GiB / project / month | JSON lines, info level |
| Azure Container Apps | 180k vCPU-s, 360k GiB-s, 2M requests / subscription / month | Scale-to-zero API + hourly job at 0.25 vCPU |
| Key Vault Standard | none (about $0.03 per 10k operations) | Secret reads at revision/execution start: cents per year |

Spend controls, strongest first:

1. `api_max_instances = 2`.
2. One task per job execution and no retries.
3. The per-run write cap.
4. Per-source daily request budgets.
5. The Cloud Run spend cap (manual).
6. Budget alerts.

## OpenTofu notes

- The HCL is plain Terraform-compatible. Both `tofu` 1.13 and `terraform` 1.12 validate it, and
  CI uses `tofu`.
- The `.terraform.lock.hcl` files are generated by OpenTofu with hashes for linux and darwin on
  amd64 and arm64. `terraform init` rewrites them with registry.terraform.io entries. Don't commit
  that rewrite; regenerate with
  `tofu providers lock -platform=linux_amd64 -platform=linux_arm64 -platform=darwin_amd64 -platform=darwin_arm64`.
- **State encryption is optional.** It is OpenTofu-only, configured through the `TF_ENCRYPTION`
  environment variable, so the code stays Terraform-readable. The state holds no secret values,
  because secrets never pass through IaC. Before turning it on, migrate the existing state once:
  run `tofu apply` locally with `TF_ENCRYPTION` containing the `pbkdf2` key provider, an
  `aes_gcm` method, and `state { method = …, fallback {} }`. After that, store the same
  passphrase (at least 16 characters, no quotes) as the `TOFU_STATE_PASSPHRASE` secret for
  `infra.yml`. **Losing the passphrase loses the state.** Terraform can no longer read an
  encrypted state.
- The Azure provider is pinned to `azurerm ~> 4.81`. azurerm 5.x exists (5.16.0); upgrading is
  planned work, not a drive-by change. Google is `~> 8.12`.

## Policy-as-code exceptions

Every exception is inline, next to the resource, with its reason.

| Where | Check | Reason |
| --- | --- | --- |
| `gcp/main.tf` Artifact Registry | CKV_GCP_84 (CMEK) | A KMS key is billed monthly; the images are public build outputs |
| `gcp/github.tf` WIF provider | CKV_GCP_125 | False positive: the condition pins `assertion.sub`, but it is built from locals Checkov can't evaluate |
| `gcp/run.tf` public invoker | CKV_GCP_102 | Public by design; Firebase ID-token auth, rate limits and max instances in-app |
| `azure-lab/main.tf` Key Vault | CKV_AZURE_109 / 189, CKV2_AZURE_32, Trivy AZU-0013 | Network-restricting the vault needs a billed private endpoint |
| `bicep/modules/keyvault.bicep` | 2 network checks | Same reason as the row above |
| `services/aggregator/Dockerfile` | CKV_DOCKER_7 | False positive: `FROM ${ARG}`, where both ARGs are tag + digest pinned |
| `cd.yml`, `infra.yml` | CKV_GHA_7 (no `workflow_dispatch` inputs) | Neither builds an artifact: the inputs pick an already-signed digest / plan-vs-apply. The build workflow (`ci.yml`) has no inputs |
| `.checkov.yaml` (global) | CKV_DOCKER_2 | No HEALTHCHECK in a distroless image; every platform probes `/healthz` |
| `.trivyignore` | DS-0026, KSV-0125 | Same HEALTHCHECK reason; GHCR isn't in Trivy's trusted-registry list, and images are signed and digest-pinned |

## Teardown

- Production: set `deletion_protection = false`, apply, then `tofu destroy`. APIs stay enabled
  on purpose, and the Firebase project and Firestore are untouched. A destroyed WIF pool id is
  reserved for 30 days.
- Lab: `tofu destroy` in `infra/terraform/azure-lab`. The Key Vault stays soft-deleted for 7
  days, and the random suffix avoids name clashes on re-create.
