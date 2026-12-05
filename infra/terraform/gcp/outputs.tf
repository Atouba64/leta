output "project_number" {
  value = data.google_project.this.number
}

output "api_url" {
  description = "Cloud Run URL of the import API (map a custom domain separately if wanted)."
  value       = google_cloud_run_v2_service.api.uri
}

output "api_service_name" {
  value = google_cloud_run_v2_service.api.name
}

output "ingest_job_name" {
  value = google_cloud_run_v2_job.ingest.name
}

output "region" {
  value = var.region
}

output "artifact_registry_image" {
  description = "Image path CD copies to (GitHub variable GCP_AR_IMAGE)."
  value       = local.image_base
}

output "workload_identity_provider" {
  description = "Full provider resource name (GitHub variable GCP_WORKLOAD_IDENTITY_PROVIDER)."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "run_deployer_service_account" {
  description = "GitHub variable GCP_RUN_DEPLOYER_SA."
  value       = google_service_account.gha_run_deployer.email
}

output "firebase_deployer_service_account" {
  description = "GitHub variable GCP_FIREBASE_DEPLOYER_SA (null when disabled)."
  value       = try(google_service_account.gha_firebase_deployer[0].email, null)
}

output "infra_service_account" {
  description = "GitHub variable GCP_INFRA_SA (null when disabled)."
  value       = try(google_service_account.gha_infra[0].email, null)
}

output "runtime_service_accounts" {
  value = {
    api       = google_service_account.api.email
    ingest    = google_service_account.ingest.email
    scheduler = google_service_account.scheduler.email
  }
}

output "secret_ids" {
  description = "Env var → Secret Manager secret id. Add a version, then list the env var in wired_secrets."
  value       = { for k, s in google_secret_manager_secret.app : k => s.secret_id }
}
