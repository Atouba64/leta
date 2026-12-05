# LAB — not production. Keyless Azure → GCP federation for the lab ingest job.
#
#   Container App / Job (UAMI)
#     1. GET $IDENTITY_ENDPOINT?api-version=2019-08-01&resource=api://<fed-app-id>&client_id=<UAMI>
#        → Entra v1 access token: iss=https://sts.windows.net/<tenant>/, aud=api://<fed-app-id>,
#          sub=oid=<UAMI principal id>
#     2. POST https://sts.googleapis.com/v1/token (RFC 8693) with audience = GCP_WIF_AUDIENCE
#        → federated token (pool/provider below checks iss, aud, tid and sub)
#     3. POST iamcredentials …/serviceAccounts/leta-lab-ingest@…:generateAccessToken
#        → 1 h access token, scope datastore, for the LAB project only
#   Implemented by services/aggregator/src/auth/tokens.js (GCP_AUTH_MODE=azure-wif).
#
# Nothing here is a secret; no keys are created on either side.

data "azuread_client_config" "current" {}

# ---------------------------------------------------------------------------------------------
# Entra application = the token audience the managed identity asks for
# ---------------------------------------------------------------------------------------------
resource "azuread_application_registration" "gcp_federation" {
  display_name     = "leta-lab-gcp-federation"
  description      = "LAB: audience for Leta lab managed-identity tokens exchanged at GCP STS. Not production."
  sign_in_audience = "AzureADMyOrg"

  # v1 access tokens → iss = https://sts.windows.net/<tenant>/ (what the GCP provider trusts).
  requested_access_token_version = 1
}

# Separate resource so the URI can embed the app's own client ID without a reference cycle.
# api://<appId> also satisfies tenants whose app-management policy restricts identifier URIs.
resource "azuread_application_identifier_uri" "gcp_federation" {
  application_id = azuread_application_registration.gcp_federation.id
  identifier_uri = "api://${azuread_application_registration.gcp_federation.client_id}"
}

resource "random_uuid" "federation_role" {}

resource "azuread_application_app_role" "federation_invoke" {
  application_id       = azuread_application_registration.gcp_federation.id
  role_id              = random_uuid.federation_role.result
  allowed_member_types = ["Application"]
  display_name         = "Federation.Invoke"
  description          = "May request tokens for the Leta lab GCP federation audience."
  value                = "Federation.Invoke"
}

resource "azuread_service_principal" "gcp_federation" {
  client_id = azuread_application_registration.gcp_federation.client_id

  # Only principals holding an app role (our UAMI, below) can get a token for this audience.
  app_role_assignment_required = true

  depends_on = [azuread_application_identifier_uri.gcp_federation]
}

resource "azuread_app_role_assignment" "uami_federation" {
  app_role_id         = azuread_application_app_role.federation_invoke.role_id
  principal_object_id = azurerm_user_assigned_identity.aggregator.principal_id
  resource_object_id  = azuread_service_principal.gcp_federation.object_id
}

# ---------------------------------------------------------------------------------------------
# GCP LAB project: APIs, WIF pool/provider trusting ONLY our managed identity, target SA
# ---------------------------------------------------------------------------------------------
data "google_project" "lab" {
  project_id = var.gcp_lab_project_id
}

resource "google_project_service" "lab" {
  for_each = toset([
    "cloudresourcemanager.googleapis.com",
    "firestore.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "sts.googleapis.com",
  ])

  project            = var.gcp_lab_project_id
  service            = each.value
  disable_on_destroy = false
}

# Optional: the lab project's (default) Firestore Native database. One database per project is
# covered by the Firestore free tier.
resource "google_firestore_database" "lab" {
  count = var.gcp_lab_create_firestore_database ? 1 : 0

  project     = var.gcp_lab_project_id
  name        = "(default)"
  location_id = var.gcp_lab_firestore_location
  type        = "FIRESTORE_NATIVE"

  # Lab data is disposable, but don't let `destroy` silently drop it: removing this resource
  # from state leaves the database in place.
  deletion_policy = "ABANDON"

  depends_on = [google_project_service.lab]
}

resource "google_iam_workload_identity_pool" "azure_lab" {
  project                   = var.gcp_lab_project_id
  workload_identity_pool_id = var.gcp_wif_pool_id
  display_name              = "Azure lab (Container Apps)"
  description               = "LAB: Leta Azure Container Apps managed identity. Not production."

  depends_on = [google_project_service.lab]
}

resource "google_iam_workload_identity_pool_provider" "aca" {
  project                            = var.gcp_lab_project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.azure_lab.workload_identity_pool_id
  workload_identity_pool_provider_id = var.gcp_wif_provider_id
  display_name                       = "Entra ID (lab tenant)"
  description                        = "Trusts v1 tokens for the leta-lab-gcp-federation audience from one managed identity."

  attribute_mapping = {
    "google.subject" = "assertion.sub"
    "attribute.tid"  = "assertion.tid"
  }

  # Defence in depth on top of the audience check: right tenant AND exactly our UAMI.
  attribute_condition = "assertion.tid == '${data.azurerm_client_config.current.tenant_id}' && assertion.sub == '${azurerm_user_assigned_identity.aggregator.principal_id}'"

  oidc {
    issuer_uri        = "https://sts.windows.net/${data.azurerm_client_config.current.tenant_id}/"
    allowed_audiences = [azuread_application_identifier_uri.gcp_federation.identifier_uri]
  }
}

resource "google_service_account" "lab_ingest" {
  project      = var.gcp_lab_project_id
  account_id   = "leta-lab-ingest"
  display_name = "Leta lab ingest (Azure Container Apps)"
  description  = "LAB: impersonated by the Azure lab managed identity via WIF. Firestore access in this lab project only."

  depends_on = [google_project_service.lab]
}

resource "google_project_iam_member" "lab_ingest_datastore" {
  project = var.gcp_lab_project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.lab_ingest.email}"
}

# Only the single federated principal (our UAMI) may impersonate the SA — not the whole pool.
resource "google_service_account_iam_member" "lab_ingest_wif" {
  service_account_id = google_service_account.lab_ingest.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principal://iam.googleapis.com/projects/${data.google_project.lab.number}/locations/global/workloadIdentityPools/${google_iam_workload_identity_pool.azure_lab.workload_identity_pool_id}/subject/${azurerm_user_assigned_identity.aggregator.principal_id}"
}

locals {
  federation_audience = azuread_application_identifier_uri.gcp_federation.identifier_uri
  gcp_wif_audience    = "//iam.googleapis.com/${google_iam_workload_identity_pool_provider.aca.name}"
}
