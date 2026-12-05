locals {
  common_env = {
    APP_ENV             = "production"
    FIREBASE_PROJECT_ID = var.project_id
    LOG_LEVEL           = "info"
  }

  otel_env = var.otel_exporter_otlp_endpoint == "" ? {} : {
    OTEL_EXPORTER_OTLP_ENDPOINT = var.otel_exporter_otlp_endpoint
  }

  api_env = merge(local.common_env, local.otel_env, {
    CORS_ORIGINS = join(",", var.cors_origins)
    # Cloud Run's front end appends exactly one X-Forwarded-For hop (the client address).
    TRUST_PROXY_HOPS = "1"
  }, var.api_env)

  ingest_env = merge(local.common_env, local.otel_env, {
    # Native ADC from the metadata server; the job SA holds roles/datastore.user.
    GCP_AUTH_MODE             = "metadata"
    INGEST_MAX_WRITES_PER_RUN = tostring(var.ingest_max_writes_per_run)
    # Finish (and persist state) ~2 minutes before Cloud Run kills the task.
    INGEST_TIMEOUT_MS = tostring((var.ingest_timeout_seconds - 120) * 1000)
  }, var.ingest_env)
}

# ---------------------------------------------------------------------------------------------
# API service
# ---------------------------------------------------------------------------------------------
resource "google_cloud_run_v2_service" "api" {
  project             = var.project_id
  name                = var.api_service_name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = var.deletion_protection

  template {
    service_account                  = google_service_account.api.email
    max_instance_request_concurrency = var.api_concurrency
    timeout                          = "30s"

    scaling {
      min_instance_count = 0
      max_instance_count = var.api_max_instances
    }

    containers {
      name  = "api"
      image = var.bootstrap_api_image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = var.api_cpu
          memory = var.api_memory
        }
        # Request-based billing: CPU is only allocated (and billed) while serving a request.
        cpu_idle          = true
        startup_cpu_boost = true
      }

      dynamic "env" {
        for_each = local.api_env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = toset(var.api_wired_secrets)
        content {
          name = env.value
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app[env.value].secret_id
              version = "latest"
            }
          }
        }
      }

      startup_probe {
        http_get {
          path = "/healthz"
        }
        period_seconds    = 2
        timeout_seconds   = 1
        failure_threshold = 15
      }

      liveness_probe {
        http_get {
          path = "/healthz"
        }
        period_seconds    = 30
        timeout_seconds   = 2
        failure_threshold = 3
      }
    }
  }

  lifecycle {
    # CD (gcloud run services update --image …@sha256:…) owns the image and stamps client fields.
    ignore_changes = [
      client,
      client_version,
      template[0].containers[0].image,
      template[0].labels,
      template[0].annotations,
    ]
  }

  depends_on = [
    google_project_service.apis,
    google_secret_manager_secret_iam_member.api_access,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "public_invoker" {
  #checkov:skip=CKV_GCP_102:Public by design — browsers call it; every non-health route verifies a Firebase ID token in-app, with per-IP/per-uid rate limits and max_instance_count as the spend cap.
  count = var.api_public ? 1 : 0

  project  = var.project_id
  location = google_cloud_run_v2_service.api.location
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# ---------------------------------------------------------------------------------------------
# Ingest job + schedule
# ---------------------------------------------------------------------------------------------
resource "google_cloud_run_v2_job" "ingest" {
  project             = var.project_id
  name                = var.ingest_job_name
  location            = var.region
  deletion_protection = var.deletion_protection

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = google_service_account.ingest.email
      timeout         = "${var.ingest_timeout_seconds}s"
      # No automatic retry: the next scheduled run picks up where this one stopped (state is
      # per source), and a retry would spend more of the upstream request budgets.
      max_retries = 0

      containers {
        name  = "ingest"
        image = var.bootstrap_job_image
        args  = ["src/ingest.js", "--once"]

        resources {
          limits = {
            cpu    = var.ingest_cpu
            memory = var.ingest_memory
          }
        }

        dynamic "env" {
          for_each = local.ingest_env
          content {
            name  = env.key
            value = env.value
          }
        }

        dynamic "env" {
          for_each = toset(var.wired_secrets)
          content {
            name = env.value
            value_source {
              secret_key_ref {
                secret  = google_secret_manager_secret.app[env.value].secret_id
                version = "latest"
              }
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].template[0].containers[0].image,
      template[0].labels,
      template[0].annotations,
    ]
  }

  depends_on = [
    google_project_service.apis,
    google_project_iam_member.ingest_datastore_user,
    google_secret_manager_secret_iam_member.ingest_access,
  ]
}

resource "google_cloud_run_v2_job_iam_member" "scheduler_invoker" {
  project  = var.project_id
  location = google_cloud_run_v2_job.ingest.location
  name     = google_cloud_run_v2_job.ingest.name
  role     = "roles/run.invoker"
  member   = google_service_account.scheduler.member
}

# 3 Scheduler jobs per billing account are free; this is the only one.
resource "google_cloud_scheduler_job" "ingest" {
  project          = var.project_id
  region           = var.region
  name             = var.ingest_job_name
  description      = "Runs ${var.ingest_job_name} (node src/ingest.js --once)."
  schedule         = var.ingest_schedule
  time_zone        = "Etc/UTC"
  paused           = var.ingest_paused
  attempt_deadline = "60s"

  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.project_id}/locations/${var.region}/jobs/${google_cloud_run_v2_job.ingest.name}:run"

    oauth_token {
      service_account_email = google_service_account.scheduler.email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }

  depends_on = [google_cloud_run_v2_job_iam_member.scheduler_invoker]
}
