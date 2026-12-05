# Local Kubernetes lab: Helm, kind/k3d and Argo CD

> **LOCAL / LEARNING ONLY. Not production.** Production runs on GCP Cloud Run. This directory
> runs the same container on a laptop cluster with the controls a hardened platform enforces.
> The full walkthrough is in [docs/platform/local-kubernetes.md](../../docs/platform/local-kubernetes.md).

```text
infra/k8s/
├── kind-config.yaml               single-node kind cluster "leta" (API bound to 127.0.0.1)
├── argocd/application.yaml        Argo CD Application (GitOps sync of the chart, PSA labels)
└── helm/leta-aggregator/
    ├── values.yaml                generic hardened defaults (GHCR image)
    ├── values-kind.yaml           laptop overlay: side-loaded image, Firestore emulator, ingest suspended
    └── templates/                 api Deployment+Service, ingest CronJob, NetworkPolicies, SA, emulator
```

## Quick start (kind)

```sh
kind create cluster --config infra/k8s/kind-config.yaml
docker build -t leta-aggregator:dev -f services/aggregator/Dockerfile .
kind load docker-image leta-aggregator:dev --name leta

kubectl create namespace leta
kubectl label namespace leta \
  pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/enforce-version=latest \
  pod-security.kubernetes.io/warn=restricted pod-security.kubernetes.io/audit=restricted

helm upgrade --install leta-aggregator infra/k8s/helm/leta-aggregator -n leta \
  -f infra/k8s/helm/leta-aggregator/values-kind.yaml --wait
```

For k3d, use `k3d cluster create leta --k3s-arg "--disable=traefik@server:0"` and
`k3d image import leta-aggregator:dev -c leta`. Everything else is the same.

To run one ingest pass by hand:

```sh
kubectl -n leta create job --from=cronjob/leta-aggregator-ingest ingest-$(date +%s)
```

To tear the cluster down:

```sh
kind delete cluster --name leta
```

## Chart contract

| Area | Setting |
| --- | --- |
| Pod security | uid/gid 65532 (distroless `nonroot`), `runAsNonRoot`, read-only root filesystem, all capabilities dropped, no privilege escalation, seccomp `RuntimeDefault`. Passes PSA **restricted**. |
| Service account | dedicated account, `automountServiceAccountToken: false`. The service never calls the Kubernetes API. |
| Resources | API: requests 50m/64Mi, limits 500m/256Mi. Ingest: limit 512Mi, because the SAM.gov CSV extract (~240 MB) is stream-parsed. |
| Probes | startup and liveness on `/healthz`, readiness on `/readyz` (returns 503 while draining) |
| Ingest CronJob | `*/30 * * * *` UTC, `Forbid` concurrency, `startingDeadlineSeconds: 300`, `backoffLimit: 1`, `activeDeadlineSeconds: 900`, TTL 1 h, history 3/3. `INGEST_TIMEOUT_MS` (780 s) must be below the deadline; the chart fails to render otherwise. |
| NetworkPolicy | API: ingress on `http` from the same namespace plus `networkPolicy.apiIngressFrom`. Ingest: no ingress. Both: egress to kube-dns, and TCP 443 to public addresses only. 10/8, 172.16/12, 192.168/16, 169.254/16 (cloud metadata) and 100.64/10 are excluded. The emulator gets no egress. |
| Secrets | none in values. Set `app.existingSecret` to a Secret whose keys are env names (`SAM_API_KEY`, `RESEND_API_KEY`, …); it is mounted with `envFrom` and `optional: true`. |
| Emulator | `firestoreEmulator.enabled` runs `google-cloud-cli:594.0.1-emulators` (pinned by digest) and sets `FIRESTORE_EMULATOR_HOST`, `GCP_AUTH_MODE=none` and `FIREBASE_PROJECT_ID=demo-leta` |
| Image | `image.digest` wins over `image.tag`. Set the digest anywhere except a local cluster. |

Example Secret. Create it imperatively; never commit it.

```sh
read -rs SAM_API_KEY   # keeps the value out of shell history
kubectl -n leta create secret generic leta-aggregator-secrets --from-literal=SAM_API_KEY="$SAM_API_KEY"; unset SAM_API_KEY
helm upgrade leta-aggregator infra/k8s/helm/leta-aggregator -n leta -f infra/k8s/helm/leta-aggregator/values-kind.yaml \
  --set app.existingSecret=leta-aggregator-secrets
```

## GitOps with Argo CD

```sh
kubectl create namespace argocd
kubectl apply -n argocd --server-side -f https://raw.githubusercontent.com/argoproj/argo-cd/v3.6.4/manifests/install.yaml
kubectl apply -n argocd -f infra/k8s/argocd/application.yaml
```

The Application tracks `main` with `values-kind.yaml`, creates the `leta` namespace with PSA
`restricted` labels, and prunes and self-heals. Load the `leta-aggregator:dev` image into the
cluster before the first sync. If the repository is private, register it first with a
**read-only** credential, such as a deploy key or a fine-grained token.

## Validation (runs without a cluster)

```sh
C=infra/k8s/helm/leta-aggregator
helm lint $C --strict && helm lint $C --strict -f $C/values-kind.yaml
helm template leta-aggregator $C -n leta -f $C/values-kind.yaml > /tmp/kind.yaml
docker run --rm -v /tmp:/m:ro ghcr.io/yannh/kubeconform:v0.7.0 -strict -summary -kubernetes-version 1.34.0 /m/kind.yaml
docker run --rm -v /tmp:/m:ro bridgecrew/checkov:3 -f /m/kind.yaml --framework kubernetes --compact
```

Expected Checkov findings, all configuration-dependent and left visible on purpose:

- `CKV_K8S_43` (image digest) and `CKV_K8S_15` (pull policy). Both clear once `image.digest` is
  set. A kind side-loaded image has no registry digest and must use `pullPolicy: Never`.
- `CKV_K8S_35` (secrets as env vars). This appears only when `app.existingSecret` is set. The
  service is 12-factor and reads secrets from env, the same way as on Cloud Run and Container
  Apps.
