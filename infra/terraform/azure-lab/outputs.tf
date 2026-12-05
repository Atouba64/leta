# LAB — not production. Nothing below is a secret (IDs and URLs only).

output "resource_group_name" {
  description = "Lab resource group."
  value       = azurerm_resource_group.lab.name
}

output "api_url" {
  description = "Public URL of the lab URL-import API (scales from zero: the first request is slow)."
  value       = "https://${azurerm_container_app.api.ingress[0].fqdn}"
}

output "api_name" {
  description = "Container App name (az containerapp update -n …)."
  value       = azurerm_container_app.api.name
}

output "ingest_job_name" {
  description = "Container Apps Job name (az containerapp job start -n …)."
  value       = azurerm_container_app_job.ingest.name
}

output "uami_client_id" {
  description = "AZURE_CLIENT_ID for the workloads."
  value       = azurerm_user_assigned_identity.aggregator.client_id
}

output "uami_principal_id" {
  description = "Managed identity object ID = the `sub` claim GCP WIF sees."
  value       = azurerm_user_assigned_identity.aggregator.principal_id
}

output "key_vault_name" {
  description = "Set secret values with: az keyvault secret set --vault-name <this> --name <secret> --value …"
  value       = azurerm_key_vault.lab.name
}

output "key_vault_uri" {
  description = "Key Vault URI (trailing slash)."
  value       = azurerm_key_vault.lab.vault_uri
}

output "github_deployer_client_id" {
  description = "GitHub variable AZURE_CLIENT_ID for the lab deploy job (environment \"lab\")."
  value       = azuread_application_registration.github_deployer.client_id
}

output "tenant_id" {
  description = "GitHub variable AZURE_TENANT_ID; also the WIF issuer https://sts.windows.net/<this>/."
  value       = data.azurerm_client_config.current.tenant_id
}

output "subscription_id" {
  description = "GitHub variable AZURE_SUBSCRIPTION_ID."
  value       = data.azurerm_client_config.current.subscription_id
}

output "federation_audience" {
  description = "AZURE_FEDERATION_AUDIENCE: the Entra identifier URI the managed identity requests tokens for."
  value       = local.federation_audience
}

output "gcp_wif_audience" {
  description = "GCP_WIF_AUDIENCE: //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>."
  value       = local.gcp_wif_audience
}

output "gcp_lab_service_account" {
  description = "GCP_SERVICE_ACCOUNT impersonated by the lab job (roles/datastore.user on the lab project only)."
  value       = google_service_account.lab_ingest.email
}
