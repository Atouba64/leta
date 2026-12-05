# PRODUCTION — Leta aggregator on Cloud Run (project leta-e7d8d, us-east1).
#
#   Artifact Registry  leta                     images copied from GHCR by digest (cleanup policy)
#   Cloud Run service  leta-aggregator-api      POST /v1/import/url; min 0 instances, request billing
#   Cloud Run job      leta-aggregator-ingest   node src/ingest.js --once
#   Cloud Scheduler    leta-aggregator-ingest   triggers the job (cron, UTC)
#   Secret Manager     sam-api-key, adzuna-*, resend-api-key, otel-exporter-otlp-headers (containers only)
#   Service accounts   leta-agg-api (no roles), leta-agg-ingest (datastore.user + its secrets),
#                      leta-agg-scheduler (run.invoker on the job only), GitHub deployers (github.tf)
#   Budget             $1 / $5 / $10 alerts (budget.tf)
#
# Firestore itself (the (default) database) belongs to the Firebase project and is NOT managed here.

locals {
  apis = toset([
    "artifactregistry.googleapis.com",
    "billingbudgets.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "cloudscheduler.googleapis.com",
    "firestore.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "monitoring.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "serviceusage.googleapis.com",
    "sts.googleapis.com",
  ])

  # Secret Manager secret ids (containers only; values are never in IaC). The env var each one
  # is exposed as is derived: sam-api-key → SAM_API_KEY, otel-exporter-otlp-headers →
  # OTEL_EXPORTER_OTLP_HEADERS, …
  secret_ids = ["sam-api-key", "adzuna-app-id", "adzuna-app-key", "resend-api-key", "otel-exporter-otlp-headers"]
  secrets    = { for id in local.secret_ids : upper(replace(id, "-", "_")) => id }

  image_base = "${var.region}-docker.pkg.dev/${var.project_id}/${var.artifact_repository_id}/${var.image_name}"
}

resource "google_project_service" "apis" {
  for_each = local.apis

  project = var.project_id
  service = each.value

  # Never switch an API off on destroy: other Firebase workloads in this project depend on them.
  disable_on_destroy         = false
  disable_dependent_services = false
}

# ---------------------------------------------------------------------------------------------
# Artifact Registry (0.5 GB free; the cleanup policy keeps us well under it)
# ---------------------------------------------------------------------------------------------
resource "google_artifact_registry_repository" "images" {
  #checkov:skip=CKV_GCP_84:CMEK needs a Cloud KMS key (billed per key version per month); images are public build outputs, Google-managed encryption is sufficient.
  project       = var.project_id
  location      = var.region
  repository_id = var.artifact_repository_id
  format        = "DOCKER"
  description   = "Leta service images, copied from ghcr.io by digest after cosign verification."

  docker_config {
    # Tags are commit SHAs; an immutable tag can never be repointed at a different digest.
    immutable_tags = true
  }

  # Image scanning happens in CI (Trivy). On-push Artifact Analysis scanning is billed per image.
  vulnerability_scanning_config {
    enablement_config = "DISABLED"
  }

  cleanup_policy_dry_run = false

  # KEEP wins over DELETE: the newest N versions always survive (rollback targets).
  cleanup_policies {
    id     = "keep-most-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = var.artifact_keep_count
    }
  }

  cleanup_policies {
    id     = "delete-untagged-after-1d"
    action = "DELETE"
    condition {
      tag_state  = "UNTAGGED"
      older_than = "86400s"
    }
  }

  cleanup_policies {
    id     = "delete-older-than-7d"
    action = "DELETE"
    condition {
      tag_state  = "ANY"
      older_than = "604800s"
    }
  }

  depends_on = [google_project_service.apis]
}

# ---------------------------------------------------------------------------------------------
# Runtime identities
# ---------------------------------------------------------------------------------------------
resource "google_service_account" "api" {
  project      = var.project_id
  account_id   = "leta-agg-api"
  display_name = "Leta aggregator API (Cloud Run)"
  description  = "Runtime identity of leta-aggregator-api. Deliberately has NO project roles: the API verifies Firebase ID tokens with public JWKs and never touches Firestore."
  depends_on   = [google_project_service.apis]
}

resource "google_service_account" "ingest" {
  project      = var.project_id
  account_id   = "leta-agg-ingest"
  display_name = "Leta aggregator ingest (Cloud Run job)"
  description  = "Runtime identity of leta-aggregator-ingest: roles/datastore.user + accessor on its own secrets."
  depends_on   = [google_project_service.apis]
}

resource "google_service_account" "scheduler" {
  project      = var.project_id
  account_id   = "leta-agg-scheduler"
  display_name = "Leta aggregator scheduler"
  description  = "Used by Cloud Scheduler to call jobs:run on leta-aggregator-ingest. run.invoker on that job only."
  depends_on   = [google_project_service.apis]
}

resource "google_project_iam_member" "ingest_datastore_user" {
  project = var.project_id
  role    = "roles/datastore.user"
  member  = google_service_account.ingest.member
}

# ---------------------------------------------------------------------------------------------
# Secret Manager (6 active versions + 10k accesses/month are free; 5 secrets x 1 version fits)
# ---------------------------------------------------------------------------------------------
resource "google_secret_manager_secret" "app" {
  for_each = local.secrets

  project   = var.project_id
  secret_id = each.value

  replication {
    auto {}
  }

  labels = {
    env-var = lower(replace(each.key, "_", "-"))
  }

  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_iam_member" "ingest_access" {
  for_each = local.secrets

  project   = var.project_id
  secret_id = google_secret_manager_secret.app[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.ingest.member
}

resource "google_secret_manager_secret_iam_member" "api_access" {
  for_each = toset(var.api_wired_secrets)

  project   = var.project_id
  secret_id = google_secret_manager_secret.app[each.value].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.api.member
}
