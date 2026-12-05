# No static credentials anywhere:
#   * on a laptop: `gcloud auth application-default login` (your own user, short-lived tokens)
#   * in GitHub Actions: OIDC → Workload Identity Federation (google-github-actions/auth)
provider "google" {
  project = var.project_id
  region  = var.region

  # Budgets (billingbudgets API) reject user ADC without a quota project. Sending
  # X-Goog-User-Project = this project fixes that and keeps API quota attributed here.
  user_project_override = true
  billing_project       = var.project_id

  default_labels = {
    app        = "leta"
    component  = "aggregator"
    managed-by = "opentofu"
  }
}

data "google_project" "this" {
  project_id = var.project_id
}
