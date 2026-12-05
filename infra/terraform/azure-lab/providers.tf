# LAB — not production. No static credentials anywhere:
#   * on a laptop: `az login` (azurerm/azuread) + `gcloud auth application-default login` (google)
#   * in GitHub Actions: OIDC → `azure/login` (ARM_USE_OIDC=true) and OIDC → GCP WIF
provider "azurerm" {
  # Required by azurerm 4.x; null falls back to ARM_SUBSCRIPTION_ID / the az CLI default.
  subscription_id = var.subscription_id

  # Entra auth to storage (state backend and any data-plane calls); shared keys stay disabled.
  storage_use_azuread = true

  # Register only what the lab uses instead of the provider's long default list (which needs
  # subscription-wide rights). Registration itself is free. Microsoft.OperationalInsights is
  # listed because Container Apps environments have historically required it to be registered
  # even when no Log Analytics workspace is attached.
  resource_provider_registrations = "none"
  resource_providers_to_register = [
    "Microsoft.App",
    "Microsoft.Consumption",
    "Microsoft.KeyVault",
    "Microsoft.ManagedIdentity",
    "Microsoft.OperationalInsights",
  ]

  features {
    key_vault {
      # Purge protection is on, so purging on destroy is impossible anyway; a destroyed vault
      # stays soft-deleted for 7 days. The random name suffix means a re-apply doesn't collide.
      purge_soft_delete_on_destroy    = false
      recover_soft_deleted_key_vaults = true
    }
    resource_group {
      prevent_deletion_if_contains_resources = true
    }
  }
}

provider "azuread" {
  # null falls back to ARM_TENANT_ID / the az CLI tenant.
  tenant_id = var.tenant_id
}

provider "google" {
  project = var.gcp_lab_project_id
  region  = var.gcp_region
}
