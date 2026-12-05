# =============================================================================================
#  Leta aggregator — AZURE CONTAINER APPS LEARNING LAB — NOT PRODUCTION
# =============================================================================================
#  Production runs on GCP Cloud Run (infra/terraform/gcp). This root is the canonical definition
#  of the optional Azure lab; infra/bicep is its Bicep mirror (same names and settings). Deploy
#  one or the other into a subscription, never both.
#
#  rg-leta-lab
#  ├─ id-leta-lab-aggregator   user-assigned identity: Key Vault references + Azure→GCP WIF
#  ├─ kv-leta-lab-xxxxx        Key Vault Standard, RBAC only, no secret values in IaC/state
#  ├─ cae-leta-lab             Container Apps environment — Consumption profile only, logs: none
#  ├─ leta-aggregator-api      Container App, scale 0→2, public GHCR image
#  ├─ leta-aggregator-ingest   Container Apps Job, cron (UTC): node src/ingest.js --once
#  └─ budget-leta-lab          $1/month alert
#  + federation.tf: Entra app (token audience) → WIF pool in the SEPARATE GCP lab project
#  + github.tf:     GitHub OIDC deployer for the lab (environment "lab"), least-privilege role
#
#  Cost guardrails — each of these is a billed meter (~$0.10/h since 2026-09-01) or needs one,
#  so none are used: Dedicated workload profiles, VNet/private endpoints, planned-maintenance
#  windows, Log Analytics ingestion, ACR (images come from public GHCR).
# =============================================================================================

data "azurerm_client_config" "current" {}

locals {
  # Keep the run (and its final state write) inside the platform's hard replica timeout.
  replica_timeout_seconds = 900
  ingest_timeout_ms       = (local.replica_timeout_seconds - 120) * 1000 # 780000

  # Env shared by the API and the job (mirrors baseEnv in infra/bicep/main.bicep).
  common_env = merge(
    {
      APP_ENV                   = "lab"
      NODE_ENV                  = "production"
      LOG_LEVEL                 = "info"
      FIREBASE_PROJECT_ID       = var.gcp_lab_project_id
      GCP_AUTH_MODE             = "azure-wif"
      AZURE_CLIENT_ID           = azurerm_user_assigned_identity.aggregator.client_id
      AZURE_FEDERATION_AUDIENCE = local.federation_audience
      GCP_WIF_AUDIENCE          = local.gcp_wif_audience
      GCP_SERVICE_ACCOUNT       = google_service_account.lab_ingest.email
      OTEL_SERVICE_NAME         = "leta-aggregator"
      OTEL_RESOURCE_ATTRIBUTES  = "deployment.environment=lab,cloud.provider=azure"
    },
    var.otel_endpoint == "" ? {} : { OTEL_EXPORTER_OTLP_ENDPOINT = var.otel_endpoint },
  )

  api_env = merge(
    local.common_env,
    {
      PORT = "8080"
      # Container Apps ingress (Envoy) appends exactly one X-Forwarded-For hop.
      TRUST_PROXY_HOPS = "1"
    },
    var.cors_origins == "" ? {} : { CORS_ORIGINS = var.cors_origins },
  )

  ingest_env = merge(
    local.common_env,
    {
      INGEST_MAX_WRITES_PER_RUN = tostring(var.max_writes_per_run)
      INGEST_TIMEOUT_MS         = tostring(local.ingest_timeout_ms)
    },
  )

  budget_start_date = var.budget_start_date != null ? "${var.budget_start_date}T00:00:00Z" : formatdate("YYYY-MM-01'T'00:00:00Z", timestamp())

  budget_notifications = {
    actual50    = { threshold = 50, threshold_type = "Actual" }
    actual100   = { threshold = 100, threshold_type = "Actual" }
    forecast100 = { threshold = 100, threshold_type = "Forecasted" }
  }
}

resource "azurerm_resource_group" "lab" {
  name     = var.resource_group_name
  location = var.location
  tags     = var.tags
}

# ---------------------------------------------------------------------------------------------
# Identity — one user-assigned identity for both workloads
# ---------------------------------------------------------------------------------------------
resource "azurerm_user_assigned_identity" "aggregator" {
  name                = "id-leta-lab-aggregator"
  location            = azurerm_resource_group.lab.location
  resource_group_name = azurerm_resource_group.lab.name
  tags                = var.tags
}

# ---------------------------------------------------------------------------------------------
# Key Vault — Standard, RBAC only. Secret VALUES never pass through IaC or state:
#   az keyvault secret set --vault-name <kv> --name sam-api-key --value "$SAM_API_KEY"
# ---------------------------------------------------------------------------------------------
resource "random_string" "kv_suffix" {
  length  = 5
  lower   = true
  upper   = false
  numeric = true
  special = false
}

resource "azurerm_key_vault" "lab" {
  #checkov:skip=CKV_AZURE_109:Network-restricting the vault needs a billed Private Endpoint (or a VNet-integrated environment); Container Apps on the Consumption profile without VNet resolve Key Vault references over the public endpoint, and Container Apps is not a "trusted Microsoft service" for the firewall bypass. Access is RBAC-only and scoped to this vault.
  #checkov:skip=CKV_AZURE_189:Same reason — disabling public network access requires a billed Private Endpoint for the Consumption environment to reach the vault.
  #checkov:skip=CKV2_AZURE_32:Private endpoints carry an hourly meter; out of scope for a $1 lab.
  name                = "kv-leta-lab-${random_string.kv_suffix.result}"
  location            = azurerm_resource_group.lab.location
  resource_group_name = azurerm_resource_group.lab.name
  tenant_id           = data.azurerm_client_config.current.tenant_id
  sku_name            = "standard"
  tags                = var.tags

  rbac_authorization_enabled      = true
  soft_delete_retention_days      = 7
  purge_protection_enabled        = true
  enabled_for_deployment          = false
  enabled_for_disk_encryption     = false
  enabled_for_template_deployment = false
  public_network_access_enabled   = true

  # Same reason as the checkov skips above: a default-deny ACL needs a billed Private Endpoint.
  #trivy:ignore:AZU-0013
  network_acls {
    bypass         = "AzureServices"
    default_action = "Allow"
  }
}

resource "azurerm_role_assignment" "kv_secrets_user" {
  scope                = azurerm_key_vault.lab.id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.aggregator.principal_id
  principal_type       = "ServicePrincipal"
  description          = "Leta lab workloads read Key Vault references."
}

resource "azurerm_role_assignment" "kv_secrets_officer" {
  for_each = toset(var.key_vault_secret_officer_ids)

  scope                = azurerm_key_vault.lab.id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = each.value
  description          = "Operator who sets Leta lab secret values out-of-band."
}

# ---------------------------------------------------------------------------------------------
# Container Apps environment — Consumption profile only, no log storage
# ---------------------------------------------------------------------------------------------
resource "azurerm_container_app_environment" "lab" {
  name                = "cae-leta-lab"
  location            = azurerm_resource_group.lab.location
  resource_group_name = azurerm_resource_group.lab.name
  tags                = var.tags

  # null + no workspace = destination "none": logs are streamed (az containerapp logs show
  # --follow) but never stored, so there is no ingestion bill.
  # Zone redundancy stays off (the default; it would also require a VNet subnet).
  logs_destination = var.logs_destination == "none" ? null : var.logs_destination

  # Serverless Consumption profile only: billed per second of use against the monthly free
  # grant; scales to zero. No Dedicated profile (always-on, billed hourly).
  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

# ---------------------------------------------------------------------------------------------
# URL-import API — scale to zero
# ---------------------------------------------------------------------------------------------
resource "azurerm_container_app" "api" {
  name                         = "leta-aggregator-api"
  resource_group_name          = azurerm_resource_group.lab.name
  container_app_environment_id = azurerm_container_app_environment.lab.id
  workload_profile_name        = "Consumption"
  revision_mode                = "Single"
  max_inactive_revisions       = 2
  tags                         = var.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.aggregator.id]
  }

  dynamic "secret" {
    for_each = var.key_vault_secrets
    content {
      name                = secret.key
      key_vault_secret_id = "${azurerm_key_vault.lab.vault_uri}secrets/${secret.key}"
      identity            = azurerm_user_assigned_identity.aggregator.id
    }
  }

  ingress {
    external_enabled           = true
    target_port                = 8080
    transport                  = "http"
    allow_insecure_connections = false

    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    min_replicas = var.api_min_replicas
    max_replicas = var.api_max_replicas

    http_scale_rule {
      name                = "http"
      concurrent_requests = tostring(var.api_concurrent_requests)
    }

    container {
      name   = "api"
      image  = var.image
      args   = ["src/server.js"]
      cpu    = 0.25
      memory = "0.5Gi"

      dynamic "env" {
        for_each = local.api_env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = var.key_vault_secrets
        content {
          name        = env.value
          secret_name = env.key
        }
      }

      startup_probe {
        transport               = "HTTP"
        path                    = "/healthz"
        port                    = 8080
        interval_seconds        = 2
        failure_count_threshold = 30
      }

      liveness_probe {
        transport               = "HTTP"
        path                    = "/healthz"
        port                    = 8080
        interval_seconds        = 20
        timeout                 = 3
        failure_count_threshold = 3
      }

      readiness_probe {
        transport               = "HTTP"
        path                    = "/readyz"
        port                    = 8080
        interval_seconds        = 10
        timeout                 = 3
        failure_count_threshold = 2
      }
    }
  }

  lifecycle {
    # CD (az containerapp update --image …@sha256:…) owns the running image.
    ignore_changes = [template[0].container[0].image]
  }

  # Key Vault references resolve at revision start, so the read grant must exist first.
  depends_on = [azurerm_role_assignment.kv_secrets_user]
}

# ---------------------------------------------------------------------------------------------
# Ingest — scheduled Container Apps Job, billed only while a replica runs
# ---------------------------------------------------------------------------------------------
resource "azurerm_container_app_job" "ingest" {
  name                         = "leta-aggregator-ingest"
  location                     = azurerm_resource_group.lab.location
  resource_group_name          = azurerm_resource_group.lab.name
  container_app_environment_id = azurerm_container_app_environment.lab.id
  workload_profile_name        = "Consumption"
  tags                         = var.tags

  # Hard stop per run; INGEST_TIMEOUT_MS (780 s) is lower so the run records its state first.
  replica_timeout_in_seconds = local.replica_timeout_seconds
  replica_retry_limit        = 1

  schedule_trigger_config {
    cron_expression          = var.ingest_cron
    parallelism              = 1
    replica_completion_count = 1
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.aggregator.id]
  }

  dynamic "secret" {
    for_each = var.key_vault_secrets
    content {
      name                = secret.key
      key_vault_secret_id = "${azurerm_key_vault.lab.vault_uri}secrets/${secret.key}"
      identity            = azurerm_user_assigned_identity.aggregator.id
    }
  }

  template {
    container {
      name  = "ingest"
      image = var.image
      # Image ENTRYPOINT is node; args replace CMD (src/server.js).
      args   = ["src/ingest.js", "--once"]
      cpu    = 0.25
      memory = "0.5Gi"

      dynamic "env" {
        for_each = local.ingest_env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = var.key_vault_secrets
        content {
          name        = env.value
          secret_name = env.key
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].container[0].image]
  }

  # The first scheduled run should find the Key Vault grant, the Entra app-role assignment and
  # the GCP impersonation grant already in place.
  depends_on = [
    azurerm_role_assignment.kv_secrets_user,
    azuread_app_role_assignment.uami_federation,
    google_service_account_iam_member.lab_ingest_wif,
    google_project_iam_member.lab_ingest_datastore,
  ]
}

# ---------------------------------------------------------------------------------------------
# Budget — alerts only; it never stops spend. Tear the lab down when you're done.
# ---------------------------------------------------------------------------------------------
resource "azurerm_consumption_budget_resource_group" "lab" {
  name              = "budget-leta-lab"
  resource_group_id = azurerm_resource_group.lab.id
  amount            = var.budget_amount
  time_grain        = "Monthly"

  time_period {
    start_date = local.budget_start_date
  }

  dynamic "notification" {
    for_each = local.budget_notifications
    content {
      enabled        = true
      operator       = "GreaterThanOrEqualTo"
      threshold      = notification.value.threshold
      threshold_type = notification.value.threshold_type
      contact_emails = var.budget_contact_emails
      contact_roles  = ["Owner"]
    }
  }

  lifecycle {
    # start_date is derived from the clock on first apply; don't re-plan it every month.
    ignore_changes = [time_period]
  }
}
