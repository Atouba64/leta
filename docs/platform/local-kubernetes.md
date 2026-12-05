# Local Kubernetes lab

> **Learning environment. Not production.** Production for the aggregator is GCP Cloud Run.
> There is an optional Azure Container Apps lab in `infra/bicep` and `infra/terraform/azure-lab`.
> This lab runs the **same container image** on a laptop Kubernetes cluster (kind or k3d). The
> point is to practise the controls a hardened enterprise or DoD-style platform enforces:
> Pod Security "restricted", default-deny networking, GitOps with Argo CD, no static credentials,
> and pinned images. It costs nothing and needs no cloud account.

Command reference: [infra/k8s/README.md](../../infra/k8s/README.md).

## How the three runtimes line up

| Concern | Production: Cloud Run | Azure lab: Container Apps | Local lab: Kubernetes |
| --- | --- | --- | --- |
| API (`src/server.js`) | Cloud Run service, min 0 instances | Container App, min 0 replicas | `Deployment` + `ClusterIP` `Service` |
| Ingest (`src/ingest.js --once`) | Cloud Run Job + Cloud Scheduler | Container Apps Job (cron) | `CronJob` (`*/30`, `Forbid`) |
| Identity → Firestore | metadata-server ADC, dedicated SA with `roles/datastore.user` | managed identity → Entra token → GCP WIF → SA | Firestore **emulator** (no credentials). On GKE: Workload Identity with `gcpAuthMode: metadata` |
| Secrets | Secret Manager → env | Key Vault references → env | Kubernetes `Secret` → `envFrom` (optional) |
| Egress control | app SSRF guard | app SSRF guard | app SSRF guard **plus** `NetworkPolicy` (public 443 only) |
| Deploy | GitHub OIDC → WIF, OpenTofu | Bicep or OpenTofu | Helm, or Argo CD (GitOps) |
| Cost | $0 within free tiers | about $0, $1 budget alert | $0 (your laptop) |

The service needs no code changes between runtimes. Every difference is an environment
variable (`GCP_AUTH_MODE`, `FIRESTORE_EMULATOR_HOST`, `FIREBASE_PROJECT_ID`, …). That is
12-factor config doing its job.

## What's in the cluster

```text
namespace leta  (PSA enforce=restricted)
├── Deployment  leta-aggregator-api        ── Service :80 → :8080
├── CronJob     leta-aggregator-ingest     (suspended in values-kind.yaml; run it by hand)
├── Deployment  leta-aggregator-firestore  ── Service :8080   (emulator, in-memory)
├── ServiceAccount leta-aggregator         (token automount off)
└── NetworkPolicies
      api       ingress: same namespace → :http      egress: kube-dns, public :443, emulator
      ingest    ingress: none                        egress: kube-dns, public :443, emulator
      firestore ingress: api/ingest → :8080          egress: none
```

## Walkthrough

1. **Create the cluster.** Run `kind create cluster --config infra/k8s/kind-config.yaml`. You get
   one node with the API server bound to `127.0.0.1`. NetworkPolicy is enforced on kind
   ≥ v0.24.0 (kindnet with kube-network-policies) and always on k3d/k3s.
2. **Build and side-load the image.** The kind overlay uses `leta-aggregator:dev` with
   `pullPolicy: Never`, so nothing is pulled from a registry and the cluster runs exactly what
   you built. The Dockerfile runs the unit tests during the build.
3. **Create the namespace with Pod Security labels.** `enforce=restricted` makes the API server
   reject any pod that runs as root, keeps capabilities, allows privilege escalation or lacks a
   seccomp profile. The chart is written to pass it. To watch the control work, override
   `containerSecurityContext.runAsNonRoot=false` and see the pod refused.
4. **Install with Helm.** `helm upgrade --install … -f values-kind.yaml --wait`. With the overlay,
   the workloads get `FIRESTORE_EMULATOR_HOST`, `GCP_AUTH_MODE=none` and
   `FIREBASE_PROJECT_ID=demo-leta`. Firebase treats `demo-` projects as emulator-only, which
   matches `tests/emulator`.
5. **Exercise it.**
   - API: `kubectl -n leta port-forward svc/leta-aggregator-api 8080:80`, then
     `curl localhost:8080/healthz`.
   - Ingest: `kubectl -n leta create job --from=cronjob/leta-aggregator-ingest ingest-$(date +%s)`,
     then follow it with `kubectl -n leta logs -f job/<name>`.
   - The run is bounded twice. `INGEST_MAX_WRITES_PER_RUN` caps Firestore writes, and
     `INGEST_TIMEOUT_MS` (780 s) ends the run cleanly before `activeDeadlineSeconds` (900 s)
     would kill the pod.
   - Inspect the data: port-forward the emulator and query
     `/v1/projects/demo-leta/databases/(default)/documents/jobs`.
6. **Feed it data (optional).** Connectors with no configuration skip themselves. Public
   sources need no key. Try
   `--set-string app.extraEnv.GREENHOUSE_BOARDS=<board>` or the SAM.gov public CSV, which is
   used automatically when no `SAM_API_KEY` is set. The SAM CSV is about 240 MB; it is fetched on
   the first run of each UTC day and conditionally after that. That is why the kind overlay
   suspends the schedule.
7. **Switch to GitOps (optional).** Install Argo CD (pinned release manifest) and apply
   `infra/k8s/argocd/application.yaml`. Argo CD now owns the release: it creates the namespace
   with PSA labels, renders the chart from `main`, and reverts drift (`selfHeal`). Try
   `kubectl -n leta scale deploy/leta-aggregator-api --replicas=3` and watch it snap back to 1.

## Security controls and what they demonstrate

| Control | Where | Enterprise / DoD analogue |
| --- | --- | --- |
| Distroless, non-root (65532), read-only root FS, `drop: [ALL]`, seccomp `RuntimeDefault` | Dockerfile + chart securityContext | hardened-container baselines (minimal base images, STIG-style container hardening) |
| PSA `restricted` on the namespace | namespace labels / Argo CD `managedNamespaceMetadata` | admission-time policy enforcement (the built-in counterpart of Kyverno/Gatekeeper) |
| Default-deny `NetworkPolicy`, internet 443 only, private/metadata ranges blocked | `networkpolicy.yaml` | zero-trust segmentation; blocks SSRF pivots to cloud metadata |
| No service-account token in pods | `automountServiceAccountToken: false` | least privilege toward the control plane |
| No secrets in Git; optional `Secret` via `envFrom` | `app.existingSecret` | secrets kept out of source; a sealed-secrets or external-secrets operator is the next step |
| Images pinned by digest (emulator; app via `image.digest`) | values | supply-chain integrity (pairs with cosign signatures from CI) |
| GitOps reconcile with prune and self-heal | Argo CD Application | declarative, auditable change control |
| Static checks: `helm lint`, kubeconform (strict), Checkov | see infra/k8s/README.md | shift-left policy-as-code |

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `ErrImageNeverPull` | The image isn't on the node. Run `kind load docker-image leta-aggregator:dev --name leta` again after every rebuild. |
| Pod `Forbidden: violates PodSecurity "restricted"` | A values override weakened the securityContext. Diff your `--set`s against `values.yaml`. |
| Ingest can't resolve or reach hosts | Your DNS pods may use a different label. Set `networkPolicy.dns.*`. A corporate proxy on a private range is blocked by design; allow it with `networkPolicy.extraEgress`. |
| Emulator `OOMKilled` or slow to become ready | Raise `firestoreEmulator.resources.limits.memory`. Startup allows up to 120 s. |
| `helm template` fails with `ingest.timeoutMs must be below…` | Keep `ingest.timeoutMs` below `ingest.activeDeadlineSeconds × 1000`. |

## Deliberately out of scope

- **Real Firestore from a laptop cluster.** It would need a credential inside the cluster, and this
  repo carries no static cloud keys. Use the emulator locally. On GKE, use Workload Identity
  (`serviceAccount.annotations`, `app.gcpAuthMode=metadata`,
  `networkPolicy.allowMetadataServer=true`).
- Ingress controller and TLS, HPA, PodDisruptionBudget, multi-node scheduling. A single-replica
  learning cluster doesn't need them. Production scaling is Cloud Run's job.
