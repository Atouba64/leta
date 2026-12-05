# CI/CD

GitHub Actions is the primary and only deploying pipeline. `azure-pipelines.yml` is an optional
Azure DevOps mirror of the checks, for practice; it never publishes or deploys.

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `.github/workflows/ci.yml` | push to `main` / `feature/**`, PRs to `main`, manual | Tests, secret scan, SAST, IaC scan, container build, scan and SBOM. On `main` it also pushes to GHCR, signs and attests. |
| `.github/workflows/cd.yml` | after CI **succeeds** on a push to `main`; manual (redeploy/rollback) | Verifies the signature, then deploys to Cloud Run (production), Firebase rules/indexes (opt-in) and Azure lab (opt-in) |
| `.github/workflows/infra.yml` | PR/push touching `infra/**`; manual | OpenTofu fmt/validate (both roots), Bicep build/lint, Helm lint + kubeconform; manual approval-gated `tofu plan`/`apply` for production |
| `.github/dependabot.yml` | weekly/monthly | Action SHAs, the Dockerfile base images, functions + emulator npm deps, OpenTofu providers, with a release **cooldown** |

## CI jobs

```text
secrets ─┐
         ├─▶ container (build → smoke → Trivy → SBOM → [main] push, cosign sign + attest, provenance)
test ────┤
         └─▶ sast (Opengrep → SARIF; SonarQube Cloud if SONAR_TOKEN)
iac (independent: Checkov + Trivy config)
```

| Job | Fails the build when |
| --- | --- |
| **secrets** | gitleaks finds anything in the **full git history** (`.gitleaks.toml`). |
| **test** | Any of these fail: `scripts/site/build.mjs --check`, `scripts/registry/build-registry.mjs --check`, `packages/core` tests, `functions` tests + lint (after `vendor-core.mjs`), `services/aggregator` tests (with coverage), or the emulator suite in `tests/emulator` (Firestore/Storage rules + function handlers; Temurin JDK 21). |
| **sast** | Opengrep finds an **ERROR**-severity hit from our rules in `.semgrep/`. All findings go to code scanning as SARIF. |
| **iac** | Checkov fails any check (Terraform, Bicep, Dockerfile, GitHub Actions, secrets, and the Helm chart rendered digest-pinned in namespace `leta`), or Trivy config finds HIGH/CRITICAL. |
| **container** | The image fails to build. Unit tests run in the build stage. Also fails if the smoke test can't reach `/healthz` / `/readyz` under `--read-only --cap-drop ALL`, if the user isn't `65532`, or if Trivy finds a **fixable CRITICAL**. |

On `main` only, the container job also:

1. Pushes `ghcr.io/atouba64/leta-aggregator:sha-<commit>` and `:main`.
2. Runs `cosign sign` keyless, by digest, with a Fulcio certificate whose identity is this
   workflow on `refs/heads/main`.
3. Runs `cosign attest --type cyclonedx` with the SBOM.
4. Runs `actions/attest-build-provenance`, which pushes SLSA provenance to the registry.

The build uses `provenance: false, sbom: false` in buildx. This keeps the pushed artifact a
single-platform image manifest, which `skopeo copy --preserve-digests` and Cloud Run handle
cleanly. Provenance and SBOM are attached by cosign and by GitHub attestations instead.

## Supply-chain rules

- **Pinned everything.**
  - Every `uses:` points at a full 40-character commit SHA with a `# vX.Y.Z` comment. Opengrep
    rule `leta-gha-unpinned-action` enforces this.
  - Container tools run from digest-pinned images: gitleaks 8.30.1, Checkov 3.4.14, kubeconform
    0.7.0.
  - Opengrep is a release binary verified by SHA-256.
  - `trivy-action` is ≥ 0.35.0 (this repo's minimum) and is SHA-pinned, with the Trivy version
    itself pinned.
  - Base images are tag **and** digest pinned in the Dockerfile.
- **Dependabot cooldown.** Updates are proposed only after a release has aged 5–14 days.
- **Least privilege.** The workflow default is `contents: read` (CD: `{}`). Each job adds only
  what it needs: `packages: write`, `id-token: write` and `attestations: write` for the
  container job on main, and `security-events: write` for SARIF. `persist-credentials: false` is
  set on every checkout.
- **No `pull_request_target`, no untrusted interpolation in `run:`.** Opengrep rules
  `leta-gha-pull-request-target-checkout` and `leta-gha-script-injection` enforce this.
  `actionlint` is clean.
- **Deploy only what CI signed.** CD refuses to continue unless both `cosign verify` and
  `cosign verify-attestation --type cyclonedx` pass for identity
  `https://github.com/Atouba64/leta/.github/workflows/ci.yml@refs/heads/main`. Deploys always
  reference an image **digest**, never a tag.

## Security scanners

| Tool | Config | Notes |
| --- | --- | --- |
| gitleaks | `.gitleaks.toml` | Default rules, plus one allowlist: the **public Firebase Web API key**, and only for the `gcp-api-key`/`generic-api-key` rules, in `website/` files, with the `AIza…` shape. The key identifies the project; access is enforced by Security Rules and Auth. Anywhere else it still fails. |
| Opengrep (LGPL fork of the Semgrep CE engine) | `.semgrep/leta.yml`, `.semgrepignore` | Our own 14 rules. No registry packs are pulled; Semgrep-maintained rules have used a restrictive licence since Dec 2024. The rules cover: the product rule (never fetch login-walled platforms), eval / new Function, child_process in services, TLS verification off, unverified JWT decode, weak hashes, Math.random for secrets, service-account key material, error stacks to clients, wildcard CORS, and the GitHub Actions injection, pinning and `pull_request_target` checks. |
| Checkov | `.checkov.yaml` | Skips are **inline** with reasons, and only for paid-resource checks or false positives. See [infrastructure.md](infrastructure.md#policy-as-code-exceptions). |
| Trivy | `.trivyignore` | Config scan fails on HIGH/CRITICAL. Image scan fails on fixable CRITICAL. The SBOM is CycloneDX. |
| SonarQube Cloud | `sonar-project.properties` | Optional. Runs only when the `SONAR_TOKEN` secret exists; aggregator lcov coverage is included. |
| Dependabot alerts / code scanning | repo settings | SARIF from Opengrep and Checkov appears under Security → Code scanning. The repo is public, so code scanning is free. |

Current non-blocking finding to know about: `functions/index.js` uses `cors({ origin: true })`
(rule `leta-cors-wildcard-with-credentials`, WARNING). It belongs to the functions owner.

## CD flow

```text
CI success on main ──▶ resolve: skopeo inspect ghcr…:sha-<commit> → digest
                                cosign verify + verify-attestation (CI on main only)
                    ├─▶ cloud-run (env: production)  OIDC → WIF → gha-run-deployer
                    │     skopeo copy --preserve-digests GHCR → Artifact Registry (:sha-<commit>)
                    │     gcloud run services update / jobs update --image …@sha256:…
                    │     curl /healthz
                    ├─▶ firebase (env: production, opt-in)  OIDC → WIF → gha-firebase-deployer
                    │     firebase deploy --only firestore:rules,firestore:indexes,storage[,functions]
                    └─▶ azure-lab (env: lab, opt-in)  OIDC → Entra federated credential
                          az containerapp update / az containerapp job update --image ghcr…@sha256:…
```

- Each deploy job is **skipped** while its variables are unset, so merging this before
  bootstrapping anything is safe.
- **Rollback.** Run CD manually with `digest = sha256:…`, a previous digest; Artifact Registry
  keeps the last 5. The rollback image is tagged `digest-<12 hex>` in AR, because AR tags are
  immutable. See [runbook.md](runbook.md#rollback).
- **Firebase functions are opt-in** (`FIREBASE_DEPLOY_FUNCTIONS=true`). A CI deploy has no
  `functions/.env`. Deploying functions from CI before all runtime settings live in Secret Manager
  (`defineSecret`) or committed `.env.<project>` files would ship functions **without** their
  environment. No `--force` is used, so the CLI refuses to delete functions or indexes that
  aren't in the repo.

## GitHub configuration

**Environments** (Settings → Environments):

| Environment | Protection | Used by |
| --- | --- | --- |
| `production` | Required reviewer(s); deployment branches: `main` only | `cd.yml` cloud-run + firebase. The WIF subject `repo:Atouba64/leta:environment:production` is the only one the deployers accept. |
| `lab` | Optional reviewer; `main` only | `cd.yml` azure-lab. The Entra federated credential subject is `…:environment:lab`. |
| `infra` | Required reviewer(s); `main` only | `infra.yml` gcp plan/apply (only if `enable_github_infra = true`) |

**Repository variables** (Settings → Secrets and variables → Actions → Variables). Use
repository-level variables: job-level `if:` conditions read them before an environment is
selected, so environment-scoped variables would not work there. None of these are secret.

| Variable | Value / where it comes from | Needed for |
| --- | --- | --- |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | `tofu output -raw workload_identity_provider` (`projects/<num>/locations/global/workloadIdentityPools/github/providers/github-actions`) | all GCP jobs |
| `GCP_RUN_DEPLOYER_SA` | `tofu output -raw run_deployer_service_account` | Cloud Run deploy |
| `GCP_FIREBASE_DEPLOYER_SA` | `tofu output -raw firebase_deployer_service_account` | Firebase deploy |
| `FIREBASE_DEPLOY_ENABLED` | `true` to enable the Firebase job | Firebase deploy |
| `FIREBASE_DEPLOY_FUNCTIONS` | `true` to include functions (see the warning above) | Firebase deploy |
| `GCP_PROJECT_ID`, `GCP_REGION` | optional; defaults `leta-e7d8d`, `us-east1` | CD |
| `GCP_AR_IMAGE` | optional; `tofu output -raw artifact_registry_image` | CD |
| `GCP_API_SERVICE`, `GCP_INGEST_JOB` | optional; defaults `leta-aggregator-api`, `leta-aggregator-ingest` | CD |
| `GCP_INFRA_SA` | `tofu output -raw infra_service_account` (when `enable_github_infra = true`) | infra.yml gcp |
| `GCP_TFSTATE_BUCKET` | `leta-e7d8d-tfstate` | infra.yml gcp |
| `GCP_TFVARS` | HCL body of non-secret tfvars (billing account, `alert_emails`, `ingest_env`, `wired_secrets`, …) | infra.yml gcp |
| `AZURE_CLIENT_ID` | lab output `github_deployer_client_id` | Azure lab deploy |
| `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` | lab outputs `tenant_id`, `subscription_id` | Azure lab deploy |
| `AZURE_LAB_RESOURCE_GROUP` | optional; default `rg-leta-lab` | Azure lab deploy |
| `AZURE_LAB_AUTO_DEPLOY` | `true` to deploy the lab on every main build (otherwise manual only) | Azure lab deploy |

**Repository secrets.** All are optional. There are no cloud credentials, ever.

| Secret | Purpose |
| --- | --- |
| `SONAR_TOKEN` | SonarQube Cloud analysis token (sonarcloud.io → My Account → Security). |
| `TOFU_STATE_PASSPHRASE` | OpenTofu state encryption passphrase, if enabled (see infrastructure.md). |

The **GHCR package** `leta-aggregator` is created on the first `main` build. Make it public once
(package settings) so the Azure lab can pull it anonymously. The Cloud Run path logs in, so it
works either way.

## Running the same checks locally

```sh
npm test --prefix services/aggregator                     # + npm run test:coverage
docker build -f services/aggregator/Dockerfile -t leta-aggregator:local .
docker run --rm -v "$PWD:/repo" -w /repo ghcr.io/gitleaks/gitleaks:v8.30.1 git --config .gitleaks.toml --redact .
opengrep scan --config .semgrep/ --severity ERROR --error .      # brew/curl install, v2.1.0
helm template leta-aggregator infra/k8s/helm/leta-aggregator -n leta --set image.digest=sha256:$(printf 0%.0s {1..64}) > /tmp/k8s/p.yaml
docker run --rm -v "$PWD:/src" -v /tmp/k8s:/k8s:ro -w /src bridgecrew/checkov:3.4.14 --config-file .checkov.yaml -d /src -d /k8s
docker run --rm -v "$PWD:/src:ro" -w /src aquasec/trivy:0.77.0 config --severity HIGH,CRITICAL .
docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:latest
(cd infra/terraform/gcp && tofu fmt -check && tofu init -backend=false && tofu validate)
pre-commit run --all-files                                # .pre-commit-config.yaml
```

## Azure DevOps mirror (optional)

`azure-pipelines.yml` runs gitleaks, the build checks and unit tests, the container build, a
Trivy image scan and Checkov on a Microsoft-hosted `ubuntu-24.04` agent, with no service
connections. Use it to learn the YAML schema and Azure Pipelines' UI. Keep GitHub Actions as
the source of truth, and don't add a deploy stage there: two deployers for one environment
will drift.
