# Azure Container Apps lab: Bicep

> **LAB — NOT PRODUCTION.** Production runs on GCP Cloud Run (`infra/terraform/gcp`).
> This is the Bicep mirror of `infra/terraform/azure-lab`, kept so the Azure side can be
> learned in its native IaC language. **Terraform/OpenTofu is the canonical lab definition.**
> If the two disagree, Terraform wins. Deploy one or the other, never both into the same
> resource group.

## What it deploys

| Resource | Name | Notes |
| --- | --- | --- |
| Resource group | `rg-leta-lab` | subscription-scope deployment creates it |
| User-assigned identity | `id-leta-lab-aggregator` | Key Vault references + Azure→GCP federation |
| Key Vault (Standard) | `kv-leta-lab-<5 chars>` | RBAC only, soft delete 7 d, purge protection on, **no secret values in IaC** |
| Container Apps environment | `cae-leta-lab` | **Consumption profile only**, logs destination `none` |
| Container App | `leta-aggregator-api` | scale 0→1, public GHCR image, external HTTPS ingress |
| Container Apps Job | `leta-aggregator-ingest` | cron `17 * * * *` (UTC), runs `node src/ingest.js --once` |
| Budget | `budget-leta-lab` | **$1/month** alerts at 50 % / 100 % actual, plus 100 % forecast |

The suffix is `take(uniqueString(subscription, rg), 5)`, which is stable per subscription.
Terraform uses a random suffix, so the two produce different vault names.

### Cost guardrails (why it stays at about $0)

- **Consumption profile only.** No Dedicated workload profile, no planned-maintenance window,
  no VNet or private endpoint. Since 2026-09-01 those features carry hourly meters.
- **Scale to zero.** The API has `minReplicas: 0`. The job bills only while a replica runs. Both
  draw on the monthly free grant of vCPU-seconds, GiB-seconds and requests.
- **Logs destination `none`.** Nothing goes into Log Analytics. Live logs still work with
  `az containerapp logs show --follow`.
- **No container registry.** The image is pulled anonymously from public GHCR.
- **Key Vault Standard.** It charges per operation (fractions of a cent here). Secret values are
  read when a revision or execution starts.
- **The budget only alerts; it does not stop spending.** Delete the lab when you are done
  (see Teardown).

## How the lab reaches Firestore (no static credentials)

```text
Container App / Job ──IDENTITY_ENDPOINT──▶ Entra token (aud = api://<appId>, sub = UAMI object id)
        └──▶ GCP STS token exchange (WIF pool/provider in the SEPARATE lab project)
              └──▶ iamcredentials generateAccessToken (lab SA, roles/datastore.user only)
                    └──▶ Firestore REST in the lab project
```

The service implements this flow as `GCP_AUTH_MODE=azure-wif` (see
`services/aggregator/src/auth/tokens.js`). The lab must **never** point at the production project
`leta-e7d8d`.

## Prerequisites

- Azure CLI 2.6x or newer with Bicep (`az bicep install`). You need **Contributor** and **User
  Access Administrator** on the subscription. The template creates role assignments.
- A **separate** GCP project for the lab, with Firestore (Native mode) created and these APIs
  enabled: `iam`, `iamcredentials`, `sts` and `firestore`.
- The image is published publicly at `ghcr.io/atouba64/leta-aggregator`.

## Deploy

### 1. Entra application (the federation audience)

```sh
APP_ID=$(az ad app create --display-name leta-lab-gcp-wif --query appId -o tsv)
az ad app update --id "$APP_ID" --identifier-uris "api://$APP_ID"
az ad sp create --id "$APP_ID"   # a managed identity can only get tokens for apps with a service principal
```

Leave `requestedAccessTokenVersion` unset, which gives v1 tokens. The issuer is then
`https://sts.windows.net/<tenantId>/`.

### 2. Azure resources

```sh
export LETA_LAB_FEDERATION_AUDIENCE="api://$APP_ID"
export LETA_LAB_GCP_PROJECT_ID='<lab-project-id>'
export LETA_LAB_GCP_WIF_AUDIENCE='//iam.googleapis.com/projects/<lab-project-number>/locations/global/workloadIdentityPools/azure-lab/providers/aca'
export LETA_LAB_GCP_SERVICE_ACCOUNT="leta-lab-aggregator@${LETA_LAB_GCP_PROJECT_ID}.iam.gserviceaccount.com"
export LETA_LAB_IMAGE='ghcr.io/atouba64/leta-aggregator:<immutable-tag-or-@sha256-digest>'
export LETA_LAB_KV_OPERATOR_ID=$(az ad signed-in-user show --query id -o tsv)   # lets you set secrets
export LETA_LAB_BUDGET_EMAIL='<you@example.com>'                               # optional

cd infra/bicep
az deployment sub create -n leta-lab -l eastus2 -f main.bicep -p main.bicepparam
az deployment sub show -n leta-lab --query properties.outputs
```

The outputs used below are `apiFqdn`, `uamiClientId`, `uamiPrincipalId`, `tenantId`,
`keyVaultName` and `keyVaultUri`.

The app starts before step 3 is finished. Until federation is configured, `/healthz` returns 200
but Firestore calls fail, which is expected.

### 3. GCP side (lab project)

`infra/terraform/azure-lab` does this through its `google` provider alias. To do it by hand:

```sh
P=$LETA_LAB_GCP_PROJECT_ID; N=$(gcloud projects describe $P --format='value(projectNumber)')
gcloud iam workload-identity-pools create azure-lab --project $P --location global
gcloud iam workload-identity-pools providers create-oidc aca --project $P --location global \
  --workload-identity-pool azure-lab --issuer-uri "https://sts.windows.net/<tenantId>/" \
  --allowed-audiences "api://$APP_ID" --attribute-mapping "google.subject=assertion.sub"
gcloud iam service-accounts create leta-lab-aggregator --project $P
gcloud projects add-iam-policy-binding $P --role roles/datastore.user \
  --member "serviceAccount:leta-lab-aggregator@$P.iam.gserviceaccount.com"
gcloud iam service-accounts add-iam-policy-binding leta-lab-aggregator@$P.iam.gserviceaccount.com \
  --project $P --role roles/iam.workloadIdentityUser \
  --member "principal://iam.googleapis.com/projects/$N/locations/global/workloadIdentityPools/azure-lab/subject/<uamiPrincipalId>"
```

### 4. Secrets (optional; every connector works without them, keyed ones stay inert)

A Key Vault reference to a secret that doesn't exist **fails the revision**. Create the secret
first, then list its name in `keyVaultSecrets` in `main.bicepparam` and redeploy.

| Key Vault secret | Env var | Source |
| --- | --- | --- |
| `sam-api-key` | `SAM_API_KEY` | SAM.gov account → API key. **Expires every 90 days.** Record the issue date as `SAM_API_KEY_ISSUED_AT`; alerts fire at day 75 and day 85 (see the platform runbook). Without a key, SAM runs on the public CSV extract. |
| `adzuna-app-id` / `adzuna-app-key` | `ADZUNA_APP_ID` / `ADZUNA_APP_KEY` | developer.adzuna.com. Needs an Adzuna **commercial licence** and an attribution logo of at least 116×23 px. |
| `resend-api-key` | `RESEND_API_KEY` | resend.com. Without it, alert e-mails are skipped. |
| `otel-exporter-otlp-headers` | `OTEL_EXPORTER_OTLP_HEADERS` | OTLP backend auth header, e.g. a free Grafana Cloud stack. Pair it with the `otelEndpoint` parameter. |

```sh
read -rs SAM_API_KEY    # no echo, no shell history; process substitution adds no trailing newline
az keyvault secret set --vault-name <keyVaultName> --name sam-api-key --file <(printf %s "$SAM_API_KEY") -o none
unset SAM_API_KEY
```

### 5. Verify

```sh
curl -s https://<apiFqdn>/healthz
az containerapp job start -g rg-leta-lab -n leta-aggregator-ingest
az containerapp job execution list -g rg-leta-lab -n leta-aggregator-ingest -o table
az containerapp logs show -g rg-leta-lab -n leta-aggregator-api --follow
```

## Teardown

```sh
az group delete -n rg-leta-lab --yes
```

Purge protection keeps the vault name reserved for 7 days. To redeploy in that window, run
`az keyvault recover -n <keyVaultName>` first. The budget is deleted with the resource group.

## Validate locally (no Azure login needed)

```sh
az bicep build -f main.bicep --stdout >/dev/null
az bicep build-params -f main.bicepparam --stdout >/dev/null   # needs the LETA_LAB_* env vars above
az bicep lint -f main.bicep
docker run --rm -v "$PWD":/b:ro bridgecrew/checkov:3 -d /b --framework bicep --compact
```

`bicepconfig.json` makes the security linter rules errors. Typed arrays (`string[]`) and
multi-line function arguments are avoided on purpose: Checkov's Bicep parser can't read them.

Checkov suppressions, both on the Key Vault:

- `CKV_AZURE_109` and `CKV_AZURE_189` (Key Vault firewall and public access). A Consumption
  environment without VNet integration resolves Key Vault references over the public endpoint.
  Closing the vault would need a billed Private Endpoint. Access is RBAC-only and scoped to the
  one vault.
