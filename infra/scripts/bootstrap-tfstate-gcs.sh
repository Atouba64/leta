#!/usr/bin/env bash
# =============================================================================================
#  Bootstrap the OpenTofu/Terraform state bucket for PRODUCTION (infra/terraform/gcp).
#
#  Creates (idempotently — safe to re-run):
#    * gs://<project>-tfstate in us-east1 (a GCS free-tier region): uniform bucket-level access,
#      public access prevention enforced, object versioning, soft delete 7 days
#    * lifecycle: keep the 10 newest noncurrent versions, delete noncurrent versions after 30 days
#    * enables storage.googleapis.com if needed
#  and prints the backend.hcl to use with `tofu init -backend-config=backend.hcl`.
#
#  Usage:   infra/scripts/bootstrap-tfstate-gcs.sh [project] [location]
#  Env:     PROJECT_ID (default leta-e7d8d), LOCATION (default us-east1), BUCKET (default
#           <project>-tfstate), STATE_PREFIX (default gcp/production)
#  Needs:   gcloud, `gcloud auth login` as someone with storage.admin on the project.
#  Secrets: none. No keys are created; OpenTofu later authenticates with your ADC
#           (`gcloud auth application-default login`) or, in CI, OIDC → Workload Identity.
# =============================================================================================
set -euo pipefail

die() {
  echo "error: $*" >&2
  exit 1
}
log() { echo "==> $*" >&2; }

command -v gcloud >/dev/null 2>&1 || die "gcloud not found (https://cloud.google.com/sdk/docs/install)"

PROJECT_ID="${1:-${PROJECT_ID:-leta-e7d8d}}"
LOCATION="${2:-${LOCATION:-us-east1}}"
BUCKET="${BUCKET:-${PROJECT_ID}-tfstate}"
STATE_PREFIX="${STATE_PREFIX:-gcp/production}"

[[ "$PROJECT_ID" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]] || die "invalid project id: $PROJECT_ID"
[[ "$BUCKET" =~ ^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$ ]] || die "invalid bucket name: $BUCKET"

ACCOUNT="$(gcloud config get-value account 2>/dev/null || true)"
[[ -n "$ACCOUNT" ]] || die "not logged in: run 'gcloud auth login'"
log "project=$PROJECT_ID location=$LOCATION bucket=gs://$BUCKET (as $ACCOUNT)"

log "enabling storage.googleapis.com (no-op if already enabled)"
gcloud services enable storage.googleapis.com --project "$PROJECT_ID" --quiet

if gcloud storage buckets describe "gs://$BUCKET" --project "$PROJECT_ID" --format='value(name)' >/dev/null 2>&1; then
  log "bucket exists; re-applying settings"
else
  log "creating bucket"
  gcloud storage buckets create "gs://$BUCKET" \
    --project "$PROJECT_ID" \
    --location "$LOCATION" \
    --default-storage-class STANDARD \
    --uniform-bucket-level-access \
    --public-access-prevention \
    --soft-delete-duration 7d \
    --quiet
fi

# Versioning is the undo button for a corrupted/overwritten state file.
gcloud storage buckets update "gs://$BUCKET" \
  --versioning \
  --uniform-bucket-level-access \
  --public-access-prevention \
  --soft-delete-duration 7d \
  --quiet

LIFECYCLE="$(mktemp)"
trap 'rm -f "$LIFECYCLE"' EXIT
cat >"$LIFECYCLE" <<'JSON'
{
  "rule": [
    { "action": { "type": "Delete" }, "condition": { "isLive": false, "numNewerVersions": 10 } },
    { "action": { "type": "Delete" }, "condition": { "isLive": false, "daysSinceNoncurrentTime": 30 } }
  ]
}
JSON
gcloud storage buckets update "gs://$BUCKET" --lifecycle-file "$LIFECYCLE" --quiet

log "done. backend.hcl for infra/terraform/gcp:"
cat <<EOF
bucket = "$BUCKET"
prefix = "$STATE_PREFIX"
EOF
