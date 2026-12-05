# PRODUCTION — GCP project leta-e7d8d (us-east1).
# Written for OpenTofu (preferred) and kept Terraform-compatible: no OpenTofu-only syntax in
# these files. Optional OpenTofu state encryption is configured outside the code through the
# TF_ENCRYPTION environment variable (see docs/platform/infrastructure.md), so the Terraform
# CLI can still parse everything here.
terraform {
  required_version = ">= 1.9.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }

  # Partial configuration: `tofu init -backend-config=backend.hcl` (see backend.hcl.example).
  # Create the bucket first with infra/scripts/bootstrap-tfstate-gcs.sh.
  backend "gcs" {}
}
