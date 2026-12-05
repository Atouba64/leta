#!/usr/bin/env bash
# =============================================================================================
#  Bootstrap the OpenTofu/Terraform state backend for the Azure LAB (infra/terraform/azure-lab).
#  LAB — not production (production state lives in GCS; see bootstrap-tfstate-gcs.sh).
#
#  Creates (idempotently — safe to re-run):
#    * resource group rg-leta-tfstate
#    * StorageV2 / Standard_LRS account stletatfstate<suffix>: HTTPS only, TLS 1.2+, no public
#      blob access, NO shared-key access (Entra auth only), blob versioning, 7-day blob and
#      container soft delete, CanNotDelete lock
#    * private container "tfstate"
#    * "Storage Blob Data Contributor" on the account for the signed-in user
#  and prints the backend.hcl to use with `tofu init -backend-config=backend.hcl`.
#
#  Usage:   infra/scripts/bootstrap-tfstate-azure.sh [location] [suffix]
#  Env:     LOCATION (default eastus2), SUFFIX (default: 6 hex chars derived from the
#           subscription ID, so re-runs hit the same account), AZURE_SUBSCRIPTION_ID (default:
#           the az CLI's current subscription), TFSTATE_RESOURCE_GROUP (default rg-leta-tfstate),
#           ASSIGNEE_OBJECT_ID + ASSIGNEE_PRINCIPAL_TYPE (when logged in as a service principal)
#  Needs:   az CLI, `az login` as someone who can create resource groups and role assignments
#           (Owner or Contributor + User Access Administrator on the subscription).
#  Secrets: none. Nothing is written to disk.
# =============================================================================================
set -euo pipefail

die() {
  echo "error: $*" >&2
  exit 1
}
log() { echo "==> $*" >&2; }

command -v az >/dev/null 2>&1 || die "az CLI not found (https://learn.microsoft.com/cli/azure/install-azure-cli)"

LOCATION="${1:-${LOCATION:-eastus2}}"
SUFFIX="${2:-${SUFFIX:-}}"
RG="${TFSTATE_RESOURCE_GROUP:-rg-leta-tfstate}"
CONTAINER="tfstate"
STATE_KEY="azure-lab.tfstate"

SUB="${AZURE_SUBSCRIPTION_ID:-}"
if [[ -z "$SUB" ]]; then
  SUB="$(az account show --query id -o tsv 2>/dev/null)" || die "not logged in: run 'az login' first"
fi
[[ "$SUB" =~ ^[0-9a-fA-F-]{36}$ ]] || die "could not determine the subscription ID (got '$SUB')"

sha256_hex() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi
}

if [[ -z "$SUFFIX" ]]; then
  SUFFIX="$(printf '%s' "$SUB" | sha256_hex | cut -c1-6)"
fi
SA="stletatfstate${SUFFIX}"
[[ "$SA" =~ ^[a-z0-9]{3,24}$ ]] || die "storage account name '$SA' must be 3-24 lowercase letters/digits (suffix ≤ 11 chars)"

log "subscription:    $SUB"
log "resource group:  $RG ($LOCATION)"
log "storage account: $SA"

az group create \
  --subscription "$SUB" \
  --name "$RG" \
  --location "$LOCATION" \
  --tags project=leta purpose=tfstate environment=lab managed-by=bootstrap-script \
  -o none

if az storage account show --subscription "$SUB" -g "$RG" -n "$SA" -o none 2>/dev/null; then
  log "storage account exists — re-applying hardening settings"
  az storage account update \
    --subscription "$SUB" -g "$RG" -n "$SA" \
    --https-only true \
    --min-tls-version TLS1_2 \
    --allow-blob-public-access false \
    --allow-shared-key-access false \
    -o none
else
  available="$(az storage account check-name --subscription "$SUB" --name "$SA" --query nameAvailable -o tsv)"
  [[ "$available" == "true" ]] || die "storage account name '$SA' is taken globally; pass another suffix: $0 $LOCATION <suffix>"
  log "creating storage account"
  az storage account create \
    --subscription "$SUB" -g "$RG" -n "$SA" \
    --location "$LOCATION" \
    --sku Standard_LRS \
    --kind StorageV2 \
    --access-tier Hot \
    --https-only true \
    --min-tls-version TLS1_2 \
    --allow-blob-public-access false \
    --allow-shared-key-access false \
    --tags project=leta purpose=tfstate environment=lab managed-by=bootstrap-script \
    -o none
fi

log "enabling blob versioning and 7-day soft delete"
az storage account blob-service-properties update \
  --subscription "$SUB" -g "$RG" --account-name "$SA" \
  --enable-versioning true \
  --enable-delete-retention true --delete-retention-days 7 \
  --enable-container-delete-retention true --container-delete-retention-days 7 \
  -o none

SCOPE="$(az storage account show --subscription "$SUB" -g "$RG" -n "$SA" --query id -o tsv)"

ASSIGNEE="${ASSIGNEE_OBJECT_ID:-}"
PTYPE="${ASSIGNEE_PRINCIPAL_TYPE:-User}"
if [[ -z "$ASSIGNEE" ]]; then
  ASSIGNEE="$(az ad signed-in-user show --query id -o tsv 2>/dev/null || true)"
fi
[[ -n "$ASSIGNEE" ]] || die "could not resolve the signed-in user (service principal login?). Set ASSIGNEE_OBJECT_ID and ASSIGNEE_PRINCIPAL_TYPE=ServicePrincipal"

existing="$(az role assignment list --subscription "$SUB" --assignee "$ASSIGNEE" --role "Storage Blob Data Contributor" --scope "$SCOPE" --query 'length(@)' -o tsv)"
if [[ "$existing" == "0" ]]; then
  log "granting Storage Blob Data Contributor to $ASSIGNEE ($PTYPE)"
  az role assignment create \
    --subscription "$SUB" \
    --assignee-object-id "$ASSIGNEE" \
    --assignee-principal-type "$PTYPE" \
    --role "Storage Blob Data Contributor" \
    --scope "$SCOPE" \
    -o none
else
  log "Storage Blob Data Contributor already assigned"
fi

# Data-plane RBAC can take a minute or two to propagate; retry the (idempotent) create.
log "creating private container '$CONTAINER' (waits for RBAC propagation)"
ok=false
for _ in $(seq 1 18); do
  if az storage container create \
    --account-name "$SA" \
    --name "$CONTAINER" \
    --auth-mode login \
    --public-access off \
    -o none 2>/dev/null; then
    ok=true
    break
  fi
  sleep 10
done
[[ "$ok" == "true" ]] || die "could not create container '$CONTAINER' after 3 minutes — check the role assignment, then re-run"

# Protects the state account from accidental deletion (needs Owner / User Access Administrator).
if ! az lock create \
  --subscription "$SUB" \
  --name tfstate-do-not-delete \
  --lock-type CanNotDelete \
  -g "$RG" \
  --resource-name "$SA" \
  --resource-type Microsoft.Storage/storageAccounts \
  --notes "OpenTofu/Terraform state for the Leta Azure lab" \
  -o none 2>/dev/null; then
  log "warning: could not create the CanNotDelete lock (missing Microsoft.Authorization/locks/* permission?) — continuing"
fi

log "done. Save this as infra/terraform/azure-lab/backend.hcl (git-ignored):"
cat <<EOF
resource_group_name  = "$RG"
storage_account_name = "$SA"
container_name       = "$CONTAINER"
key                  = "$STATE_KEY"
subscription_id      = "$SUB"
use_azuread_auth     = true
EOF
