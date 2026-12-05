# ---------------------------------------------------------------------------------------------
# Project
# ---------------------------------------------------------------------------------------------
variable "project_id" {
  description = "Production GCP/Firebase project."
  type        = string
  default     = "leta-e7d8d"
}

variable "region" {
  description = "Region for Cloud Run, the job, Scheduler and Artifact Registry. us-east1 is a free-tier region and matches the Cloud Functions region."
  type        = string
  default     = "us-east1"
}

variable "deletion_protection" {
  description = "Provider-level delete guard on the Cloud Run service and job. Set false (and apply) before a deliberate destroy."
  type        = bool
  default     = true
}

# ---------------------------------------------------------------------------------------------
# Images
# ---------------------------------------------------------------------------------------------
variable "artifact_repository_id" {
  description = "Artifact Registry Docker repository. CD copies the signed GHCR image here by digest."
  type        = string
  default     = "leta"
}

variable "image_name" {
  description = "Image name inside the Artifact Registry repository."
  type        = string
  default     = "leta-aggregator"
}

variable "artifact_keep_count" {
  description = "Cleanup policy: always keep this many most recent image versions (rollback targets)."
  type        = number
  default     = 5

  validation {
    condition     = var.artifact_keep_count >= 2 && var.artifact_keep_count <= 50
    error_message = "Keep between 2 and 50 versions."
  }
}

variable "bootstrap_api_image" {
  description = "Image used only on the very first apply, before CD has pushed anything. CD owns the image afterwards (lifecycle ignore_changes)."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello:latest"
}

variable "bootstrap_job_image" {
  description = "Image used only on the very first apply of the ingest job (see bootstrap_api_image)."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/job:latest"
}

# ---------------------------------------------------------------------------------------------
# API service (Cloud Run)
# ---------------------------------------------------------------------------------------------
variable "api_service_name" {
  type    = string
  default = "leta-aggregator-api"
}

variable "api_cpu" {
  description = "vCPU limit. Cloud Run requires >= 1 vCPU for request concurrency > 1; with request-based billing (cpu_idle) an idle instance costs nothing."
  type        = string
  default     = "1"
}

variable "api_memory" {
  type    = string
  default = "512Mi"
}

variable "api_max_instances" {
  description = "Hard ceiling on instances: the main spend cap for the public endpoint."
  type        = number
  default     = 2

  validation {
    condition     = var.api_max_instances >= 1 && var.api_max_instances <= 10
    error_message = "api_max_instances must be between 1 and 10."
  }
}

variable "api_concurrency" {
  description = "Concurrent requests per instance."
  type        = number
  default     = 40
}

variable "api_public" {
  description = "Grant roles/run.invoker to allUsers. The API is called from browsers; every non-health route verifies a Firebase ID token itself."
  type        = bool
  default     = true
}

variable "cors_origins" {
  description = "Browser origins allowed to call the API."
  type        = list(string)
  default     = ["https://leta.repair", "https://www.leta.repair"]
}

variable "api_env" {
  description = "Extra plain (non-secret) env vars for the API, merged over the defaults."
  type        = map(string)
  default     = {}
}

# ---------------------------------------------------------------------------------------------
# Ingest job (Cloud Run Job + Cloud Scheduler)
# ---------------------------------------------------------------------------------------------
variable "ingest_job_name" {
  type    = string
  default = "leta-aggregator-ingest"
}

variable "ingest_schedule" {
  description = "Cron (UTC) for the ingest run. Each source also has its own minIntervalMinutes, so a frequent trigger is cheap: not-due sources cost 0 writes."
  type        = string
  default     = "17 * * * *"
}

variable "ingest_paused" {
  description = "Pause the Scheduler trigger (the job can still be run by hand)."
  type        = bool
  default     = false
}

variable "ingest_cpu" {
  type    = string
  default = "1"
}

variable "ingest_memory" {
  description = "512Mi covers the streamed ~240 MB SAM.gov CSV extract with headroom."
  type        = string
  default     = "512Mi"
}

variable "ingest_timeout_seconds" {
  description = "Task timeout. INGEST_TIMEOUT_MS is set ~2 minutes below it so a run can record its state before being killed."
  type        = number
  default     = 900

  validation {
    condition     = var.ingest_timeout_seconds >= 300 && var.ingest_timeout_seconds <= 3600
    error_message = "ingest_timeout_seconds must be between 300 and 3600."
  }
}

variable "ingest_max_writes_per_run" {
  description = "Global Firestore write cap per ingest run (Spark free tier: 20k writes/day)."
  type        = number
  default     = 300
}

variable "ingest_env" {
  description = "Extra plain (non-secret) env vars for the ingest job, e.g. GREENHOUSE_BOARDS, LEVER_COMPANIES, RSS_FEEDS, SAM_API_KEY_ISSUED_AT, ALERTS_ENABLED."
  type        = map(string)
  default     = {}
}

# ---------------------------------------------------------------------------------------------
# Secrets (Secret Manager containers are always created; values are added out of band)
# ---------------------------------------------------------------------------------------------
variable "wired_secrets" {
  description = "Env var names whose Secret Manager secret ALREADY HAS a version and should be mounted into the ingest job. A Cloud Run revision/execution fails if it references a secret without versions, so wire a secret only after `gcloud secrets versions add`."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for s in var.wired_secrets : contains(["SAM_API_KEY", "ADZUNA_APP_ID", "ADZUNA_APP_KEY", "RESEND_API_KEY", "OTEL_EXPORTER_OTLP_HEADERS"], s)])
    error_message = "wired_secrets may only contain SAM_API_KEY, ADZUNA_APP_ID, ADZUNA_APP_KEY, RESEND_API_KEY, OTEL_EXPORTER_OTLP_HEADERS."
  }
}

variable "api_wired_secrets" {
  description = "Secrets mounted into the API service. Only the OTLP auth header is meaningful there."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for s in var.api_wired_secrets : s == "OTEL_EXPORTER_OTLP_HEADERS"])
    error_message = "api_wired_secrets may only contain OTEL_EXPORTER_OTLP_HEADERS."
  }
}

variable "otel_exporter_otlp_endpoint" {
  description = "Optional OTLP/HTTP endpoint (e.g. a free Grafana Cloud stack). Empty = telemetry off."
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------------------------
# GitHub Actions → GCP (Workload Identity Federation)
# ---------------------------------------------------------------------------------------------
variable "github_repository" {
  description = "owner/repo allowed to federate."
  type        = string
  default     = "Atouba64/leta"
}

variable "github_repository_owner_id" {
  description = "Numeric GitHub owner id (immutable, unlike the name; guards against a re-registered owner name)."
  type        = string
  default     = "78186636"
}

variable "github_deploy_environment" {
  description = "GitHub Environment whose jobs may impersonate the deployer service accounts."
  type        = string
  default     = "production"
}

variable "enable_firebase_deployer" {
  description = "Create gha-firebase-deployer (rules, indexes, storage and, when enabled in CD, functions)."
  type        = bool
  default     = true
}

variable "firebase_deployer_roles" {
  description = "Project roles for the Firebase CLI deployer. The Firebase CLI's exact needs vary by version and by which targets are deployed; tune by trial."
  type        = list(string)
  default = [
    "roles/firebaserules.admin",
    "roles/datastore.indexAdmin",
    "roles/cloudfunctions.developer",
    "roles/cloudscheduler.admin",
    "roles/eventarc.developer",
    "roles/serviceusage.serviceUsageConsumer",
    "roles/firebase.viewer",
  ]
}

variable "functions_runtime_service_account" {
  description = "Runtime SA of the 2nd-gen Cloud Functions (the deployer needs actAs on it). Null = the default compute SA."
  type        = string
  default     = null
}

variable "enable_github_infra" {
  description = "Create gha-infra for infra.yml plan/apply from GitHub. Off by default: the first apply is always a human with ADC, and many teams keep applies local."
  type        = bool
  default     = false
}

variable "github_infra_environment" {
  description = "GitHub Environment (with required reviewers) whose jobs may impersonate gha-infra."
  type        = string
  default     = "infra"
}

variable "github_infra_roles" {
  description = "Project roles for gha-infra. Budgets are not covered: they need billing-account permissions, so budget changes stay a human apply."
  type        = list(string)
  default = [
    "roles/run.admin",
    "roles/artifactregistry.admin",
    "roles/cloudscheduler.admin",
    "roles/secretmanager.admin",
    "roles/iam.serviceAccountAdmin",
    "roles/iam.workloadIdentityPoolAdmin",
    "roles/resourcemanager.projectIamAdmin",
    "roles/serviceusage.serviceUsageAdmin",
    "roles/monitoring.editor",
  ]
}

variable "tfstate_bucket" {
  description = "State bucket name (gha-infra gets objectAdmin on it). Required when enable_github_infra = true."
  type        = string
  default     = null
}

# ---------------------------------------------------------------------------------------------
# Cost guardrails & alerting
# ---------------------------------------------------------------------------------------------
variable "billing_account_id" {
  description = "Billing account (XXXXXX-XXXXXX-XXXXXX). Null = no budget is created (you need billing.budgets.create on the account)."
  type        = string
  default     = null
}

variable "budget_thresholds_usd" {
  description = "Monthly alert thresholds in USD. The budget amount is the largest one."
  type        = list(number)
  default     = [1, 5, 10]

  validation {
    condition     = length(var.budget_thresholds_usd) > 0 && alltrue([for t in var.budget_thresholds_usd : t > 0])
    error_message = "Provide at least one positive threshold."
  }
}

variable "budget_currency" {
  description = "Must match the billing account currency."
  type        = string
  default     = "USD"
}

variable "alert_emails" {
  description = "E-mail addresses for budget and (optional) SAM key-age alerts. Billing admins get budget mails regardless."
  type        = list(string)
  default     = []
}

variable "enable_sam_key_alert" {
  description = "Create a log-based alert policy for SAM_API_KEY age warnings (day 75 / day 85). Check current Cloud Monitoring alerting pricing before enabling; the same warnings always appear in sources_health/sam-gov and the job logs."
  type        = bool
  default     = false
}
