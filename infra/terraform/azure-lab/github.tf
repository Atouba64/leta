# LAB — not production. GitHub Actions → Azure (OIDC, no client secret) for lab CD.
# Only jobs running in the GitHub environment "lab" of var.github_repository can sign in, and
# the identity can only update the image of the lab Container App and Job.
#
# GitHub repo variables for .github/workflows/cd.yml (lab job):
#   AZURE_CLIENT_ID       = output github_deployer_client_id
#   AZURE_TENANT_ID       = output tenant_id
#   AZURE_SUBSCRIPTION_ID = output subscription_id

resource "azuread_application_registration" "github_deployer" {
  display_name     = "leta-lab-github-deployer"
  description      = "LAB: GitHub Actions OIDC identity that rolls the Leta lab Container App/Job image. Not production."
  sign_in_audience = "AzureADMyOrg"
}

resource "azuread_service_principal" "github_deployer" {
  client_id = azuread_application_registration.github_deployer.client_id
}

resource "azuread_application_federated_identity_credential" "github_lab" {
  application_id = azuread_application_registration.github_deployer.id
  display_name   = "github-${var.github_environment}"
  description    = "GitHub Actions, ${var.github_repository}, environment ${var.github_environment} only."
  audiences      = ["api://AzureADTokenExchange"]
  issuer         = "https://token.actions.githubusercontent.com"
  subject        = "repo:${var.github_repository}:environment:${var.github_environment}"
}

# Least-privilege custom role, assignable only inside the lab resource group.
resource "azurerm_role_definition" "lab_deployer" {
  name        = "Leta Lab Container Apps Deployer"
  scope       = azurerm_resource_group.lab.id
  description = "LAB: update the image of the Leta lab Container App and Container Apps Job."

  permissions {
    actions = [
      "Microsoft.Resources/subscriptions/resourceGroups/read",
      "Microsoft.App/managedEnvironments/read",
      "Microsoft.App/managedEnvironments/join/action",
      "Microsoft.App/containerApps/read",
      "Microsoft.App/containerApps/write",
      "Microsoft.App/containerApps/revisions/read",
      "Microsoft.App/jobs/read",
      "Microsoft.App/jobs/write",
      # Long-running operation polling. Wildcard used because the exact status/result
      # operation names under Microsoft.App/locations are unverified.
      "Microsoft.App/locations/*/read",
      # unverified: whether `az containerapp update` / `az containerapp job update` call
      # listSecrets before PUT. Lab secrets are Key Vault references (URL + identity), so this
      # exposes no secret values.
      "Microsoft.App/containerApps/listSecrets/action",
      "Microsoft.App/jobs/listSecrets/action",
      # A PUT of a resource that carries a user-assigned identity requires assign on it.
      "Microsoft.ManagedIdentity/userAssignedIdentities/read",
      "Microsoft.ManagedIdentity/userAssignedIdentities/assign/action",
    ]
    not_actions = []
  }

  assignable_scopes = [azurerm_resource_group.lab.id]
}

resource "azurerm_role_assignment" "lab_deployer" {
  scope              = azurerm_resource_group.lab.id
  role_definition_id = azurerm_role_definition.lab_deployer.role_definition_resource_id
  principal_id       = azuread_service_principal.github_deployer.object_id
  principal_type     = "ServicePrincipal"
  description        = "GitHub Actions (environment ${var.github_environment}) rolls the lab image."
}
