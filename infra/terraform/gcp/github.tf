# GitHub Actions → GCP with OIDC + Workload Identity Federation. No service-account keys exist.
#
# Trust chain: a job in Atouba64/leta that runs in the GitHub Environment "production" gets an
# OIDC token with sub = "repo:Atouba64/leta:environment:production". The provider only accepts
# tokens from this repository AND this numeric owner id; each deployer SA only accepts that exact
# subject. Environment protection rules (required reviewers, branch = main) are the human gate.

locals {
  github_pool_principal = "principal://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/subject"
  deploy_subject        = "repo:${var.github_repository}:environment:${var.github_deploy_environment}"
  infra_subject         = "repo:${var.github_repository}:environment:${var.github_infra_environment}"

  allowed_subjects  = concat([local.deploy_subject], var.enable_github_infra ? [local.infra_subject] : [])
  subject_condition = join(" || ", [for s in local.allowed_subjects : "assertion.sub == '${s}'"])

  functions_runtime_sa = coalesce(var.functions_runtime_service_account, "${data.google_project.this.number}-compute@developer.gserviceaccount.com")
}

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  description               = "OIDC federation for ${var.github_repository} (no keys). A deleted pool id is reserved for 30 days."
  depends_on                = [google_project_service.apis]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  #checkov:skip=CKV_GCP_125:False positive — the condition does pin assertion.sub to exact "repo:<owner>/<repo>:environment:<env>" values, but it is built from locals that Checkov cannot evaluate.
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-actions"
  display_name                       = "GitHub Actions OIDC"

  attribute_mapping = {
    "google.subject"                = "assertion.sub"
    "attribute.repository"          = "assertion.repository"
    "attribute.repository_owner_id" = "assertion.repository_owner_id"
    "attribute.environment"         = "assertion.environment"
    "attribute.ref"                 = "assertion.ref"
    "attribute.workflow_ref"        = "assertion.job_workflow_ref"
  }

  # Reject every token not minted for this repository under this (immutable) owner id, and —
  # defence in depth on top of the per-SA subject bindings below — every subject other than the
  # allowed GitHub Environments: a workflow job without `environment:` gets nothing.
  attribute_condition = "assertion.repository == '${var.github_repository}' && assertion.repository_owner_id == '${var.github_repository_owner_id}' && (${local.subject_condition})"

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

# ---------------------------------------------------------------------------------------------
# gha-run-deployer: push to Artifact Registry + roll the service/job to a new digest
# ---------------------------------------------------------------------------------------------
resource "google_service_account" "gha_run_deployer" {
  project      = var.project_id
  account_id   = "gha-run-deployer"
  display_name = "GitHub Actions: Cloud Run deployer"
  description  = "Impersonated only by ${local.deploy_subject}. AR writer on one repo, run.developer on one service + one job."
}

resource "google_service_account_iam_member" "gha_run_deployer_wif" {
  service_account_id = google_service_account.gha_run_deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.github_pool_principal}/${local.deploy_subject}"
}

resource "google_artifact_registry_repository_iam_member" "gha_run_deployer_writer" {
  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.gha_run_deployer.member
}

resource "google_cloud_run_v2_service_iam_member" "gha_run_deployer_service" {
  project  = var.project_id
  location = google_cloud_run_v2_service.api.location
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.developer"
  member   = google_service_account.gha_run_deployer.member
}

resource "google_cloud_run_v2_job_iam_member" "gha_run_deployer_job" {
  project  = var.project_id
  location = google_cloud_run_v2_job.ingest.location
  name     = google_cloud_run_v2_job.ingest.name
  role     = "roles/run.developer"
  member   = google_service_account.gha_run_deployer.member
}

# A new revision runs as the runtime SA, so the deployer needs actAs on exactly those two SAs.
resource "google_service_account_iam_member" "gha_run_deployer_actas" {
  for_each = {
    api    = google_service_account.api.name
    ingest = google_service_account.ingest.name
  }

  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.gha_run_deployer.member
}

# ---------------------------------------------------------------------------------------------
# gha-firebase-deployer: firebase deploy (rules, indexes, storage; functions when enabled in CD)
# ---------------------------------------------------------------------------------------------
resource "google_service_account" "gha_firebase_deployer" {
  count = var.enable_firebase_deployer ? 1 : 0

  project      = var.project_id
  account_id   = "gha-firebase-deployer"
  display_name = "GitHub Actions: Firebase deployer"
  description  = "Impersonated only by ${local.deploy_subject}. Rules/indexes/functions deploy roles."
}

resource "google_service_account_iam_member" "gha_firebase_deployer_wif" {
  count = var.enable_firebase_deployer ? 1 : 0

  service_account_id = google_service_account.gha_firebase_deployer[0].name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.github_pool_principal}/${local.deploy_subject}"
}

resource "google_project_iam_member" "gha_firebase_deployer" {
  for_each = var.enable_firebase_deployer ? toset(var.firebase_deployer_roles) : toset([])

  project = var.project_id
  role    = each.value
  member  = google_service_account.gha_firebase_deployer[0].member
}

resource "google_service_account_iam_member" "gha_firebase_deployer_actas" {
  count = var.enable_firebase_deployer ? 1 : 0

  service_account_id = "projects/${var.project_id}/serviceAccounts/${local.functions_runtime_sa}"
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.gha_firebase_deployer[0].member
}

# ---------------------------------------------------------------------------------------------
# gha-infra (optional): infra.yml plan/apply behind the "infra" environment's required reviewers
# ---------------------------------------------------------------------------------------------
resource "google_service_account" "gha_infra" {
  count = var.enable_github_infra ? 1 : 0

  project      = var.project_id
  account_id   = "gha-infra"
  display_name = "GitHub Actions: OpenTofu plan/apply"
  description  = "Impersonated only by ${local.infra_subject}."

  lifecycle {
    precondition {
      condition     = var.tfstate_bucket != null
      error_message = "enable_github_infra = true requires tfstate_bucket."
    }
  }
}

resource "google_service_account_iam_member" "gha_infra_wif" {
  count = var.enable_github_infra ? 1 : 0

  service_account_id = google_service_account.gha_infra[0].name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.github_pool_principal}/${local.infra_subject}"
}

resource "google_project_iam_member" "gha_infra" {
  for_each = var.enable_github_infra ? toset(var.github_infra_roles) : toset([])

  project = var.project_id
  role    = each.value
  member  = google_service_account.gha_infra[0].member
}

# actAs only on the runtime SAs it manages (not project-wide serviceAccountUser).
resource "google_service_account_iam_member" "gha_infra_actas" {
  for_each = var.enable_github_infra ? {
    api       = google_service_account.api.name
    ingest    = google_service_account.ingest.name
    scheduler = google_service_account.scheduler.name
  } : {}

  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.gha_infra[0].member
}

resource "google_storage_bucket_iam_member" "gha_infra_state" {
  count = var.enable_github_infra ? 1 : 0

  bucket = var.tfstate_bucket
  role   = "roles/storage.objectAdmin"
  member = google_service_account.gha_infra[0].member
}
