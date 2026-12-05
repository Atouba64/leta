# Budget alerts at $1 / $5 / $10 per month (actual spend) plus a forecast alert.
# A budget ALERTS; it never stops spending. The real caps are max_instance_count on the service,
# one task per job execution, the per-run Firestore write cap and the per-source request budgets.

locals {
  budget_amount = max(var.budget_thresholds_usd...)
}

resource "google_monitoring_notification_channel" "email" {
  for_each = toset(var.alert_emails)

  project      = var.project_id
  display_name = "Leta alerts: ${each.value}"
  type         = "email"
  labels = {
    email_address = each.value
  }

  depends_on = [google_project_service.apis]
}

resource "google_billing_budget" "monthly" {
  count = var.billing_account_id == null ? 0 : 1

  billing_account = var.billing_account_id
  display_name    = "${var.project_id} monthly"

  budget_filter {
    projects        = ["projects/${data.google_project.this.number}"]
    calendar_period = "MONTH"
    # Alert on gross usage, even when trial/promotional credits would cover it.
    credit_types_treatment = "EXCLUDE_ALL_CREDITS"
  }

  amount {
    specified_amount {
      currency_code = var.budget_currency
      units         = tostring(local.budget_amount)
    }
  }

  dynamic "threshold_rules" {
    for_each = sort(var.budget_thresholds_usd)
    content {
      threshold_percent = threshold_rules.value / local.budget_amount
      spend_basis       = "CURRENT_SPEND"
    }
  }

  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "FORECASTED_SPEND"
  }

  all_updates_rule {
    monitoring_notification_channels = [for c in google_monitoring_notification_channel.email : c.id]
    # Billing admins/users on the account still receive the default e-mails.
    disable_default_iam_recipients = false
  }

  depends_on = [google_project_service.apis]
}

# Optional: page on SAM.gov API key age (the ingest logs samKeyAgeLevel=warn from day 75 and
# samKeyAgeLevel=critical from day 85 of the 90-day key lifetime). Off by default — see the
# variable description about alerting charges.
resource "google_monitoring_alert_policy" "sam_key_age" {
  count = var.enable_sam_key_alert ? 1 : 0

  project      = var.project_id
  display_name = "SAM.gov API key nearing expiry"
  combiner     = "OR"

  conditions {
    display_name = "ingest logged a SAM key-age warning"
    condition_matched_log {
      filter = "resource.type=\"cloud_run_job\" AND resource.labels.job_name=\"${var.ingest_job_name}\" AND jsonPayload.samKeyAgeLevel=(\"warn\" OR \"critical\")"
      label_extractors = {
        level = "EXTRACT(jsonPayload.samKeyAgeLevel)"
      }
    }
  }

  alert_strategy {
    # Log-match conditions require a rate limit; one notification per day is plenty.
    notification_rate_limit {
      period = "86400s"
    }
    auto_close = "86400s"
  }

  documentation {
    content   = "Rotate the SAM.gov API key: docs/platform/runbook.md → 'SAM.gov API key rotation'. Update SAM_API_KEY_ISSUED_AT afterwards."
    mime_type = "text/markdown"
  }

  notification_channels = [for c in google_monitoring_notification_channel.email : c.id]
}
