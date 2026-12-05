# LAB — not production. Inputs for the Azure Container Apps learning lab.

# ---------------------------------------------------------------------------------------------
# Azure / Entra
# ---------------------------------------------------------------------------------------------
variable "subscription_id" {
  description = "Azure subscription for the lab. null = ARM_SUBSCRIPTION_ID or the az CLI default."
  type        = string
  default     = null

  validation {
    condition     = var.subscription_id == null || can(regex("^[0-9a-fA-F-]{36}$", var.subscription_id))
    error_message = "subscription_id must be a GUID."
  }
}

variable "tenant_id" {
  description = "Entra tenant for the azuread provider. null = ARM_TENANT_ID or the az CLI tenant."
  type        = string
  default     = null

  validation {
    condition     = var.tenant_id == null || can(regex("^[0-9a-fA-F-]{36}$", var.tenant_id))
    error_message = "tenant_id must be a GUID."
  }
}

variable "location" {
  description = "Azure region for every lab resource (matches infra/bicep/main.bicepparam)."
  type        = string
  default     = "eastus2"
}

variable "resource_group_name" {
  description = "Lab resource group."
  type        = string
  default     = "rg-leta-lab"
}

variable "tags" {
  description = "Tags applied to every Azure resource."
  type        = map(string)
  default = {
    project      = "leta"
    environment  = "lab"
    purpose      = "learning-lab-not-production"
    "managed-by" = "opentofu"
  }
}

# ---------------------------------------------------------------------------------------------
# Workloads
# ---------------------------------------------------------------------------------------------
variable "image" {
  description = "Container image (public GHCR, so no registry credentials). CD replaces it with an immutable @sha256 reference; IaC ignores later image changes."
  type        = string
  default     = "ghcr.io/atouba64/leta-aggregator:main"

  validation {
    condition     = can(regex("^[a-z0-9.-]+(:[0-9]+)?/[a-z0-9._/-]+(:[A-Za-z0-9._-]+|@sha256:[a-f0-9]{64})$", var.image))
    error_message = "image must be a full reference with a tag or @sha256 digest."
  }
}

variable "api_min_replicas" {
  description = "API minimum replicas. 0 = scale to zero (cold start on the first request, $0 idle)."
  type        = number
  default     = 0

  validation {
    condition     = var.api_min_replicas >= 0 && var.api_min_replicas <= 1
    error_message = "Keep api_min_replicas at 0 or 1 in the lab; anything above 1 is always-on spend."
  }
}

variable "api_max_replicas" {
  description = "API maximum replicas."
  type        = number
  default     = 2

  validation {
    condition     = var.api_max_replicas >= 1 && var.api_max_replicas <= 5
    error_message = "api_max_replicas must be between 1 and 5."
  }
}

variable "api_concurrent_requests" {
  description = "Concurrent HTTP requests per replica before the HTTP scale rule adds a replica."
  type        = number
  default     = 20
}

variable "cors_origins" {
  description = "Comma-separated CORS origins for the API. Empty = the service defaults (leta.repair, www, localhost:5173)."
  type        = string
  default     = ""
}

variable "ingest_cron" {
  description = "Ingest schedule, 5-field cron in UTC."
  type        = string
  default     = "17 * * * *"

  validation {
    condition     = length(split(" ", trimspace(var.ingest_cron))) == 5
    error_message = "ingest_cron must be a 5-field cron expression."
  }
}

variable "max_writes_per_run" {
  description = "INGEST_MAX_WRITES_PER_RUN — Firestore write cap per ingest run."
  type        = number
  default     = 300

  validation {
    condition     = var.max_writes_per_run >= 10 && var.max_writes_per_run <= 5000
    error_message = "max_writes_per_run must be between 10 and 5000."
  }
}

variable "otel_endpoint" {
  description = "OTLP/HTTP endpoint (e.g. a free Grafana Cloud stack). Empty = telemetry off. Auth headers belong in the otel-exporter-otlp-headers Key Vault secret."
  type        = string
  default     = ""
}

variable "logs_destination" {
  description = "Container Apps log destination. \"none\" = logs are streamed only (az containerapp logs show), never stored: $0. \"azure-monitor\" = wire diagnostic settings yourself (Log Analytics ingest is billed after the free allowance)."
  type        = string
  default     = "none"

  validation {
    condition     = contains(["none", "azure-monitor"], var.logs_destination)
    error_message = "logs_destination must be \"none\" or \"azure-monitor\"."
  }
}

# ---------------------------------------------------------------------------------------------
# Key Vault
# ---------------------------------------------------------------------------------------------
variable "key_vault_secrets" {
  description = <<-EOT
    Key Vault secrets to wire into BOTH workloads, as { "<kv-secret-name>" = "<ENV_VAR>" }, e.g.
      { "sam-api-key" = "SAM_API_KEY", "resend-api-key" = "RESEND_API_KEY" }
    Default {} on purpose: a Container Apps revision fails to provision if it references a Key
    Vault secret that does not exist yet. Create the secret first (az keyvault secret set), then
    add it here and apply.
  EOT
  type        = map(string)
  default     = {}

  validation {
    condition = alltrue([
      for name, env in var.key_vault_secrets :
      can(regex("^[a-z0-9][a-z0-9-]{0,62}$", name)) && can(regex("^[A-Z][A-Z0-9_]*$", env))
    ])
    error_message = "Keys must be lowercase Key Vault/Container Apps secret names; values must be UPPER_SNAKE env var names."
  }
}

variable "key_vault_secret_officer_ids" {
  description = "Entra object IDs allowed to set secret values (Key Vault Secrets Officer). Your own: az ad signed-in-user show --query id -o tsv"
  type        = list(string)
  default     = []
}

# ---------------------------------------------------------------------------------------------
# Budget
# ---------------------------------------------------------------------------------------------
variable "budget_amount" {
  description = "Monthly budget alert amount (billing currency, USD for most accounts). Alerts only — a budget never stops spend."
  type        = number
  default     = 1

  validation {
    condition     = var.budget_amount >= 1
    error_message = "budget_amount must be at least 1."
  }
}

variable "budget_contact_emails" {
  description = "Extra budget alert e-mails. Resource-group Owners are always notified."
  type        = list(string)
  default     = []
}

variable "budget_start_date" {
  description = "Budget start, YYYY-MM-01 (first of the current or a future month). null = first of the month at first apply. Later changes are ignored (lifecycle) to avoid drift from the moving clock."
  type        = string
  default     = null

  validation {
    condition     = var.budget_start_date == null || can(regex("^[0-9]{4}-[0-9]{2}-01$", var.budget_start_date))
    error_message = "budget_start_date must look like YYYY-MM-01."
  }
}

# ---------------------------------------------------------------------------------------------
# GitHub Actions → Azure (lab CD)
# ---------------------------------------------------------------------------------------------
variable "github_repository" {
  description = "owner/repo allowed to deploy the lab through OIDC (case-sensitive, as GitHub puts it in the token)."
  type        = string
  default     = "Atouba64/leta"

  validation {
    condition     = can(regex("^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$", var.github_repository))
    error_message = "github_repository must look like owner/repo."
  }
}

variable "github_environment" {
  description = "GitHub environment whose jobs may deploy the lab (token subject repo:<repo>:environment:<this>)."
  type        = string
  default     = "lab"
}

# ---------------------------------------------------------------------------------------------
# GCP LAB project (Firestore target of the lab) — never the production project
# ---------------------------------------------------------------------------------------------
variable "gcp_lab_project_id" {
  description = "SEPARATE GCP lab project ID that the lab ingest job writes to. Must not be leta-e7d8d."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.gcp_lab_project_id)) && var.gcp_lab_project_id != "leta-e7d8d"
    error_message = "gcp_lab_project_id must be a valid project ID and must NOT be the production project leta-e7d8d."
  }
}

variable "gcp_region" {
  description = "Default region for the google provider."
  type        = string
  default     = "us-east1"
}

variable "gcp_lab_create_firestore_database" {
  description = "Create the (default) Firestore Native database in the lab project. Leave false if it already exists."
  type        = bool
  default     = false
}

variable "gcp_lab_firestore_location" {
  description = "Location for the lab Firestore database (only used when gcp_lab_create_firestore_database = true). Cannot be changed later."
  type        = string
  default     = "us-east1"
}

variable "gcp_wif_pool_id" {
  description = "Workload identity pool ID in the lab project. Deleted pools are soft-deleted for 30 days and the ID can't be reused meanwhile (undelete it with gcloud instead)."
  type        = string
  default     = "azure-lab"
}

variable "gcp_wif_provider_id" {
  description = "Workload identity pool provider ID."
  type        = string
  default     = "aca"
}
