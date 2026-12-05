# LAB — not production. Written for OpenTofu (preferred) and kept Terraform-compatible:
# no OpenTofu-only syntax here. State encryption is configured outside this file through the
# TF_ENCRYPTION environment variable (OpenTofu only), so Terraform can still read the code.
terraform {
  required_version = ">= 1.9.0"

  required_providers {
    # Pinned to the 4.x line on purpose. azurerm 5.x exists (latest 5.16.0, 2026-12-03); moving
    # to it is planned follow-up work, not something to slip in with a routine lab change.
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.15"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.10"
    }
    # Talks ONLY to the separate GCP lab project (var.gcp_lab_project_id), never leta-e7d8d.
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }

  # Partial configuration: `tofu init -backend-config=backend.hcl` (see backend.hcl.example).
  # Create the storage account first with infra/scripts/bootstrap-tfstate-azure.sh.
  backend "azurerm" {}
}
