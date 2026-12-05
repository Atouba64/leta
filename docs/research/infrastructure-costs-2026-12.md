# Infrastructure cost and free-tier verification (as of 2026-12-04)

**Scope.** This checks the "$0/month DevSecOps stack" from the founder's PDF against official vendor pricing and docs pages, and recommends a configuration for leta.repair.

**Method.**
- Official pricing and docs pages were fetched on 2026-12-04, and every number below carries its source URL.
- A few Azure meters were read from Microsoft's official Retail Prices API because the marketing page renders prices with JavaScript.
- Anything I could not confirm on an official page is marked **(unverified)**.

**Repo facts used in this analysis** (checked in the working tree):
- `Atouba64/leta` is a **public** repo owned by a personal (non-org) account.
- `netlify.toml` publishes `website/` and **does run a build command**: `node scripts/sync-partner-tracker.js`. That contradicts `website/HOSTING.md`, which says "No build command".
- The Google Sheets tracker (`scripts/google-sheets/LetaOpsTracker.gs`) normally makes one commit with two files through the Git Data API. When that fails it falls back to the Contents API, which makes **one commit per file**. That fallback produces the "(1/2)" and "(2/2)" commit pairs in history, so every sync triggers **two** Netlify production deploys.
- Cloud Functions: `functions/package.json` pins `"engines": {"node": "20"}`, region `us-east1`, firebase-functions 6.6.0.
- There are about 14 v2 functions: callables, `api`, `stripeWebhook` and a Firestore trigger. None use `onSchedule`, so 0 of the 3 free Cloud Scheduler jobs are in use.

---

## 1. TL;DR

- **Expected monthly bill on the recommended stack: $0.** A realistic ceiling is **under $5/month** if something drifts, such as Artifact Registry over 0.5 GB, a Firestore write overage, or choosing ACR Basic. On top of that come usage-based fees (Stripe, SMS) and the domain renewal, which this report does not cover.
- 🚨 **Netlify deploy cadence is a real risk.**
  - Teams created on or after **2025-09-04** are on credit plans. The Free plan gets **300 credits/month, a hard limit**, and each successful production deploy costs **15 credits** ([N1](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/), [N2](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/)).
  - That is at most **20 deploys a month with zero traffic**. Each tracker sync is 2 deploys (30 credits).
  - When credits run out, **every site on the team is paused** and shows "Site not available" until the next cycle. **The Free plan cannot buy more credits** ([N3](https://docs.netlify.com/manage/accounts-and-billing/billing/resume-paused-projects/)).
  - Check *Usage & billing* today to see whether the team is Legacy or credit-based. Either way, stop shipping tracker data through production deploys.
- 🚨 **Node 20 for Cloud Functions was decommissioned on 2026-10-30.** You can no longer deploy or redeploy on it, and "workloads that continue to use a decommissioned runtime may be disabled" ([runtime support](https://docs.cloud.google.com/functions/docs/runtime-support)). Move to **nodejs22** (decommissions 2027-10-31) or **nodejs24** (decommissions 2028-10-31) now.
- 🚨 **Security (outside the cost scope, but urgent):**
  - `data/partner-platform-tracker.json` contains the tracker's **plaintext publish PIN** in this public repo.
  - `website/ops-tracker-data.json`, labelled "Internal", is publicly downloadable along with an unsalted SHA-256 `pinHash`.
  - The PIN gate runs only in the browser, so it does not protect the data.
- **The PDF is mostly accurate.** These claims were verified as still true: the ACA free grant (180k vCPU-s / 360k GiB-s / 2M requests), Key Vault at $0.03 per 10k operations, ACR Basic at about $5/month, HCP Terraform Free at 500 resources, SonarQube Cloud Free at 50k private LOC, and Grafana Cloud Free.
- **Things that changed in 2025–2026:**
  - GitHub Actions' included usage is now stated as a **$12 credit**, and the self-hosted-runner platform charge was **postponed**.
  - Azure DevOps **public projects are being retired**, and the free grant now requires linking a pay-as-you-go subscription.
  - Semgrep-maintained **rules are no longer OSS**.
  - The **Trivy GitHub Actions were compromised** in March 2026, so pin actions to commit SHAs.
  - **SendGrid's free plan is gone**.
  - **Firebase Extensions shut down on 2027-03-31**.
- **Backend recommendation: Option B.** Run a Cloud Run service, a Cloud Run Job and Cloud Scheduler inside the existing Firebase/GCP project.
  - A 30-minute ingest job uses about 18% of Cloud Run's **separate** Jobs free tier (240k vCPU-s / 450k GiB-s).
  - It needs no keys and adds no cross-cloud identity hop, and the bill is $0.
- **Keep Azure as a learning lab, not the production data path.** Run ACA with logs set to "none", scale to zero and a $1 budget.
  - Note that ACA in Azure Government is only **FedRAMP High / IL2**, not IL4/IL5 ([Azure Gov audit scope](https://learn.microsoft.com/en-us/azure/azure-government/compliance/azure-services-in-fedramp-auditscope)).
  - For a DoD shop, practise **kind/k3d + Helm + Argo CD** (the AKS-style skills) alongside Bicep, OIDC and Key Vault.
- **Guardrails:**
  - Blaze billing is still uncapped for Firestore and Storage. Budgets on both clouds only alert.
  - Use GCP's new **spend caps** for Cloud Run and Cloud Run functions ([spend caps](https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps)), budget alerts at $1, $5 and $10, and an Artifact Registry cleanup policy.

---

## 2. Verification table: PDF claims

| # | PDF claim | Verified value (as of 2026-12-04) | Source | Status |
|---|---|---|---|---|
| 1 | GitHub Actions Free: 2,000 min/mo for private repos, unlimited for public | Docs now state included usage as money: "GitHub Free \| 500 MB \| $12 USD", "expressed as a monetary amount". At Linux $0.006/min that is about 2,000 min, and the pricing page still says "2,000 CI/CD minutes/month". Standard hosted runners in public repos are free, and self-hosted runners "remain free". | [GH Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions), [github.com/pricing](https://github.com/pricing), [runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing) | ✅ accurate (wording changed to $) |
| 2 | Azure DevOps Basic: first 5 users free | "First 5 users free, then $6 per user per month" | [ADO pricing](https://azure.microsoft.com/en-us/pricing/details/devops/azure-devops-services/) | ✅ |
| 3 | ADO: 1 Microsoft-hosted job with 1,800 min/mo, plus 1 self-hosted job | 1 MS-hosted job, 60 min per run, 1,800 min/mo for private projects. 1 free self-hosted job with unlimited minutes. Extra jobs cost $40 (hosted) or $15 (self-hosted). | [ADO concurrent jobs](https://learn.microsoft.com/en-us/azure/devops/pipelines/licensing/concurrent-jobs), [ADO pricing](https://azure.microsoft.com/en-us/pricing/details/devops/azure-devops-services/) | ✅ |
| 4 | New ADO orgs need the free-parallelism request form | The docs now say to link the org to "a valid Azure subscription… Once you configure billing, the free grant automatically applies", and that "Azure DevOps doesn't support the Azure Free Trial", so a pay-as-you-go subscription with a card is required. Microsoft Q&A moderators in 2026 still point people to the form, so the current process is ambiguous. **ADO public projects are being retired** (announced April 2026). New public projects are blocked, and inactive ones convert to private in March 2027. | [ADO billing setup](https://learn.microsoft.com/en-us/azure/devops/organizations/billing/set-up-billing-for-your-organization-vs), [concurrent jobs](https://learn.microsoft.com/en-us/azure/devops/pipelines/licensing/concurrent-jobs), [Q&A](https://learn.microsoft.com/en-us/answers/questions/5748445/azure-devops-creation-with-free-azure-account), [public projects retirement](https://learn.microsoft.com/en-us/azure/devops/organizations/projects/public-projects-retirement) | ⚠️ changed (2026) |
| 5 | Podman / Rancher Desktop locally: $0 | Both are Apache-2.0. Docker Desktop, for contrast, is free only for companies with "fewer than 250 employees AND less than $10 million" in revenue. | [podman-desktop](https://github.com/containers/podman-desktop), [rancher-desktop](https://github.com/rancher-sandbox/rancher-desktop), [Docker license](https://docs.docker.com/subscription/desktop-license/) | ✅ |
| 6 | Multi-stage builds with distroless images | Distroless is maintained (Apache-2.0) and images are cosign-signed. Images moved to **Debian 13**, for example `nodejs22-debian13` and `nodejs24-debian13`. "Any other tags are considered deprecated and are no longer updated." | [distroless](https://github.com/GoogleContainerTools/distroless) | ⚠️ use `-debian13` tags |
| 7 | GHCR: $0 | "GitHub Packages usage is free for public packages." "Container image storage and bandwidth for the Container registry is currently free." GitHub promises at least one month's notice before billing starts. Private packages draw on the Free plan's 500 MB storage and 1 GB/mo transfer if they are ever billed. | [GitHub Packages billing](https://docs.github.com/en/billing/concepts/product-billing/github-packages) | ✅ ("currently") |
| 8 | ACR Basic about $5/mo as the upgrade | $0.1666/day (about $5.07/mo), 10 GB included, $0.10/GB-mo after that. It bills daily even when idle. | [ACR pricing](https://azure.microsoft.com/en-us/pricing/details/container-registry/) | ✅ |
| 9 | ACA consumption plan: 180k vCPU-s, 360k GiB-s, 2M requests free per month, scale to zero | "The following resources are free during each calendar month, per subscription: The first 180,000 vCPU-seconds, The first 360,000 GiB-seconds, The first 2 million HTTP requests". "When a revision is scaled to zero replicas, no resource consumption charges are incurred." East US rates: $0.000024/vCPU-s active, $0.000003/vCPU-s idle, $0.000003/GiB-s, $0.40 per million requests. | [ACA billing](https://learn.microsoft.com/en-us/azure/container-apps/billing), [ACA pricing](https://azure.microsoft.com/en-us/pricing/details/container-apps/), [Retail Prices API](https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Azure%20Container%20Apps%27%20and%20armRegionName%20eq%20%27eastus%27) | ✅ |
| 10 | Cloud Run as the alternative host | Request-based services: "First 180,000 vCPU-seconds… 360,000 GiB-seconds… 2 million requests free per month". Instance-based services: 240k vCPU-s / 450k GiB-s. **Jobs have their own free tier**: "First 240,000 vCPU-seconds… 450,000 GiB-seconds". The free tier is "aggregated across projects by billing account". | [Cloud Run pricing](https://cloud.google.com/run/pricing) | ✅ (and better than the PDF implies) |
| 11 | kind / k3d + Helm + Argo CD: $0 | kind, Helm and Argo CD are Apache-2.0. k3d is MIT. | [kind](https://github.com/kubernetes-sigs/kind), [k3d](https://github.com/k3d-io/k3d), [helm](https://github.com/helm/helm), [argo-cd](https://github.com/argoproj/argo-cd) | ✅ |
| 12 | Terraform / OpenTofu + Bicep: $0 | All are free to use. Terraform 1.6+ is under **BUSL-1.1**, and the licensor is now IBM. OpenTofu is **MPL-2.0** and has native state encryption with an `azure_vault` key provider. | [hashicorp/terraform](https://github.com/hashicorp/terraform), [OpenTofu state encryption](https://opentofu.org/docs/language/state/encryption/) | ✅ (license note) |
| 13 | HCP Terraform Free up to 500 managed resources | "Free organizations are limited to 500 managed resources." Users are unlimited, concurrency is "1 remote, 1 agent", and the API allows 30 requests/min. The **legacy user-based Free plan ended on 2026-03-31** and orgs were auto-migrated. Paid tiers cost $0.10, $0.47 or $0.99 per resource per month. | [HCP Terraform overview](https://developer.hashicorp.com/terraform/cloud-docs/overview), [HashiCorp blog](https://www.hashicorp.com/en/blog/continuing-hcp-terraform-s-enhanced-free-tier-experience), [pricing](https://www.hashicorp.com/en/pricing) | ✅ (⚠️ plan model changed 2026) |
| 14 | Remote state in Azure Storage costs pennies | Plausible for a few KB of state, but I did not price Azure Blob storage in this pass. | — | (unverified) |
| 15 | Key Vault Standard at $0.03 per 10k operations | $0.03 per 10,000 operations for secrets and RSA-2048 keys. Advanced keys $0.15 per 10k. Rotation $1 each. No free tier is listed. | [Key Vault pricing](https://azure.microsoft.com/en-us/pricing/details/key-vault/) | ✅ |
| 16 | OIDC workload identity federation (no secrets) | GitHub to Azure works through a federated credential on an Entra app or a user-assigned managed identity. Managed identities and workload identity federation are free. Workload ID Premium ($3 per identity per month) is only needed for Conditional Access. | [GitHub OIDC to Azure](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect), [Entra WIF](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation), [workload ID FAQ](https://learn.microsoft.com/en-us/entra/workload-id/workload-identities-faqs) | ✅ |
| 17 | SonarQube Cloud Free: private projects up to 50k LOC | "5 users", "50k private lines of code", "unlimited public projects". The Team plan dropped to **$34/mo for 100k LOC** ("previously listed at $65"). | [SonarQube Cloud free](https://www.sonarsource.com/products/sonarqube/cloud/signup-free/), [Sonar pricing](https://www.sonarsource.com/plans-and-pricing/) | ✅ (⚠️ Team price changed) |
| 18 | Semgrep OSS: $0 | The engine (Semgrep CE) is LGPL-2.1 and free. Since December 2024, **Semgrep-maintained rules use the restrictive "Semgrep Rules License v1.0"**. Opengrep is an LGPL fork from 2025. The hosted platform's free tier allows 10 contributors and 10 repos. | [Semgrep OSS changes](https://semgrep.dev/blog/2024/important-updates-to-semgrep-oss), [Opengrep comparison](https://semgrep.dev/docs/faq/comparisons/opengrep), [Semgrep pricing](https://semgrep.dev/pricing) | ⚠️ changed (rules license) |
| 19 | Trivy, Checkov, Gitleaks, Cosign: $0 | Trivy, Checkov and Cosign are Apache-2.0, and the gitleaks CLI is MIT. **gitleaks-action** says a license key is "required for organizations, not required for user accounts". The action itself is under a **proprietary EULA**, and the current major is **v3**. 🚨 **Trivy compromise CVE-2026-33634 / GHSA-69fq-xp46-6x23** (2026-03-19 to 2026-03-23): trivy-action tags 0.0.1–0.34.2, setup-trivy v0.2.0–v0.2.6 used unpinned, and trivy v0.69.4 were affected. Safe versions are trivy-action **0.35.0**, re-created setup-trivy **v0.2.6**, and trivy **v0.69.2/0.69.3**. | [gitleaks-action](https://github.com/gitleaks/gitleaks-action), [its EULA](https://raw.githubusercontent.com/gitleaks/gitleaks-action/master/LICENSE.txt), [gitleaks](https://github.com/gitleaks/gitleaks), [Trivy advisory](https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23) | ✅ cost / ⚠️ security |
| 20 | Grafana Cloud Free: $0 forever | 10k active metric series, 50 GB logs, 50 GB traces, 50 GB profiles per month, "14 days retention", 3 active users, 500 k6 VUh. Described as "Free forever" and "no credit card required". The inactivity policy for free stacks is not documented. | [Grafana pricing](https://grafana.com/pricing/), [Grafana free tier](https://grafana.com/products/cloud/free-tier) | ✅ (inactivity policy unverified) |

### Additional claims checked (not in the PDF)

| Item | Verified value | Source | Status |
|---|---|---|---|
| `website/HOSTING.md`: "Starter… 100 GB/month… 300 build minutes" | These are **Legacy** plan numbers. Teams created on or after 2025-09-04 are credit-based: 300 credits/month, hard limit. | [N1](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/), [Netlify legacy plans](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-legacy-plans/legacy-pricing-plans/) | ❌ likely wrong if the team is new |
| Self-hosted runner "platform charge" of $0.002/min from 2026-03-01 | **Postponed**: "We're postponing the announced billing change for self-hosted GitHub Actions to take time to re-evaluate our approach." No new date was given. Public repos remain free. | [GitHub 2026 pricing changes](https://github.com/resources/insights/2026-pricing-changes-for-github-actions), [changelog 2025-12-16](https://blog.github.com/changelog/2025-12-16-coming-soon-simpler-pricing-and-a-better-experience-for-github-actions/) | ⚠️ announced, then postponed |
| Hosted-runner prices | Up to 39% cheaper since 2026-01-01. Linux 2-core is $0.006/min. | [changelog 2026-01-01](https://blog.github.com/changelog/2026-01-01-reduced-pricing-for-github-hosted-runners-usage/), [runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing) | ⚠️ changed (cheaper) |
| Node 20 on GitHub Actions runners | Removed on 2026-09-23. Actions must run on node24, so gitleaks-action v2, which uses Node 20, no longer works. | [GitHub changelog](https://github.blog/changelog/2026-09-23-node-20-is-no-longer-available-in-github-actions/) | ⚠️ changed |
| Cloud Functions requires Blaze | "to deploy functions, your project must be on the Blaze pricing plan" | [Functions get started](https://firebase.google.com/docs/functions/get-started) | ✅ |
| Firestore no-cost quota | 1 GiB stored, 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day, 10 GiB egress/month. "Firestore allows exactly one free database per project." "No free quota for named databases." TTL deletes, PITR, backups and restores are never free. | [Firestore pricing](https://cloud.google.com/firestore/pricing), [Firestore quotas](https://firebase.google.com/docs/firestore/quotas) | ✅ (default DB only) |
| Cloud Scheduler | "Each Google billing account gets 3 jobs per month free", then $0.10 per job per 31 days. Each Firebase `onSchedule` function creates one job. | [Scheduler pricing](https://cloud.google.com/scheduler/pricing), [schedule functions](https://firebase.google.com/docs/functions/schedule-functions) | ✅ |
| Artifact Registry | 0.5 GiB-month free per billing account, then about $0.10/GiB-month. Same-region transfer is free. | [Artifact Registry pricing](https://cloud.google.com/artifact-registry/pricing) | ✅ |
| Cloud Build (used by function deploys) | "2,500 free build-minutes per month" per billing account (e2-standard-2, promotional, "subject to change"), then $0.006/min. | [Cloud Build pricing](https://cloud.google.com/build/pricing) | ⚠️ changed (the old 120 min/day is gone) |
| Cloud Storage for Firebase | Blaze is now required: "This requirement went into effect starting February 03, 2026." Spark projects lose access to all buckets. | [Storage changes FAQ](https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024) | ⚠️ changed (no impact, the project is already on Blaze) |
| Node runtimes (Cloud Run functions) | nodejs20: deprecated 2026-04-30, **decommissioned 2026-10-30**. nodejs22: 2027-04-30 / 2027-10-31. nodejs24: 2028-04-30 / 2028-10-31. nodejs26: 2029-04-30 / 2029-10-31. The local firebase-tools 15.19.1 lists nodejs22 decommission as 2028-10-31, which disagrees; trust the GCP page. | [runtime support](https://docs.cloud.google.com/functions/docs/runtime-support) | ⚠️ action required |
| GCP Workload Identity Federation with Azure | Supported. Provider issuer is `https://sts.windows.net/TENANT_ID`, the audience is an Entra app ID URI, and `sub` is the managed identity's object ID. IAM use is free. **Caveat:** the doc "covers only AWS and Azure VMs", meaning tokens from IMDS. On ACA you need an executable-sourced credential or a custom subject-token supplier. | [WIF with other clouds](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-other-clouds), [WIF with other providers](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-other-providers), [IAM pricing](https://cloud.google.com/iam/pricing) | ✅ with caveat |

---

## 3. Red flags and traps

### 3.1 Netlify Free deploy cadence (critical)

**Which plan applies.** "Starting on September 4, 2025, all new Netlify accounts will use the new credit-based pricing plans." Accounts created before that stay on Legacy plans unless they switch, and the switch is permanent ([N1](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/)). **What decides your plan is when the Netlify *team/account* was created, not the site.** Check under *Usage & billing → Billing details*.

**How the credit-based Free plan meters usage:**

| Meter | Credits | Source |
|---|---|---|
| Monthly allowance | **300, "with credit hard limit"**, no auto-recharge, 1 concurrent build | [N1](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/) |
| Successful production deploy | **15** | [N2](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/) |
| Deploy Preview or branch deploy | 0 | [N2](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/) |
| Failed deploy or rollback | 0. Canceled and skipped deploys are not addressed **(unverified)** | [N2](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/) |
| Bandwidth | **20 per GB**, up from 10 on 2026-04-14 | [N2](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/), [N4](https://www.netlify.com/changelog/2026-04-14-pricing-updates-april-2026/) |
| Web requests | **2 per 10k**, down from 3 | [N4](https://www.netlify.com/changelog/2026-04-14-pricing-updates-april-2026/) |
| Compute | 10 per GB-hour, up from 5 | [N4](https://www.netlify.com/changelog/2026-04-14-pricing-updates-april-2026/) |
| Forms | Free and unlimited, previously 1 credit per submission | [N4](https://www.netlify.com/changelog/2026-04-14-pricing-updates-april-2026/) |
| Separate build-minute meter | None ("Build minutes are not calculated as their own metric") | [billing FAQ](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/billing-faq-for-credit-based-plans/) |
| Alerts | Email and in-app at 50%, 75% and 100% | [usage monitoring](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/monitor-usage-for-credit-based-plans/) |

**When credits run out:** "all projects owned by that team enter a paused state until the start of the next billing cycle". Visitors see `Site not available`, "all deploys will pause", and "The free plan does not allow you to purchase more credits" ([N3](https://docs.netlify.com/manage/accounts-and-billing/billing/resume-paused-projects/)).

**Why each tracker sync costs 2 deploys:**
- The Apps Script falls back to the Contents API, which makes two commits about 1 second apart.
- Netlify does not cancel a running build. "When the current build completes, the newest enqueued build of identical context begins, skipping any others" ([troubleshooting](https://docs.netlify.com/build/configure-builds/troubleshooting-tips/)).
- So one sync produces one running build plus one queued build, which is **2 production deploys**.

**Monthly math on the Free plan (300 credits):**

| Scenario | Deploy credits | Traffic credits (5 GB + 100k requests) | Total | vs 300 |
|---|---|---|---|---|
| 1 deploy/day | 450 | 120 | 570 | 1.9× (paused around day 15) |
| 3 syncs/day × 2 commits = 180 deploys | 2,700 | 120 | 2,820 | 9.4× (paused around day 2) |
| 10 deploys/day = 300 | 4,500 | 120 | 4,620 | 15× |
| 10 syncs/day × 2 = 600 | 9,000 | 120 | 9,120 | 30× |

- The traffic estimate (5 GB, 100k requests) is an assumption. The rates come from [N2](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/).
- Paying your way out is not cheap. Personal is $9 for 1,000 credits and Pro is $20 for 3,000 ([pricing](https://www.netlify.com/pricing/)). Higher Pro tiers start at 5k credits for $33 and 10k for $63 ([N11](https://www.netlify.com/changelog/2026-07-14-pro-plan-credit-tiers/)). 600 deploys would need the 10k tier, about **$63/month**.

**If the team is Legacy Free instead:**
- The limits are 100 GB bandwidth and **300 build minutes/month**, both as hard limits, with 1 concurrent build ([legacy plans](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-legacy-plans/legacy-pricing-plans/)).
- Because `netlify.toml` runs a build command, every push consumes build minutes. At roughly 1 minute per build, 180–600 builds would exceed 300 minutes. The per-build duration is my estimate **(unverified)**.

**Mitigations, cheapest first:**
1. Add `[skip netlify]` to the Apps Script commit message. Netlify skips the deploy if "`[skip ci]` or `[skip netlify]`" appears in the most recent commit of a push ([manage deploys](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)). Also fix the Git Data API path so each sync is one commit.
2. Add an `ignore` command in `netlify.toml` that exits 0 when only `data/**` or `website/ops-tracker-data.json` changed ([ignore builds](https://docs.netlify.com/configure-builds/ignore-builds/)).
3. Better: stop shipping tracker data as a static file at all. Move it to Firestore behind Firebase Auth and security rules. This also fixes §3.3.
4. Best for cost and stability: move the static site to Cloudflare Workers static assets or Firebase Hosting (§5).

Note that a CLI or API `--prod` deploy from GitHub Actions is still a production deploy and still costs 15 credits (inferred from the FAQ definition, medium confidence).

### 3.2 Cloud Functions on Node 20 (critical, already past due)

- nodejs20 was **decommissioned on 2026-10-30**. At that stage "you can no longer create new workloads or update existing workloads using the runtime" and they "may be disabled" ([runtime support](https://docs.cloud.google.com/functions/docs/runtime-support)).
- The next `firebase deploy --only functions` with `"engines": {"node": "20"}` will fail.
- **Fix:** set `"engines": {"node": "22"}` (or `"24"`) and redeploy. Node 24 gives the longest runway (decommissions 2028-10-31).
- The installed firebase-tools 15.19.1 lists nodejs22 and nodejs24 as "GA" (seen in `functions/node_modules/firebase-tools/lib/deploy/functions/runtimes/supported/types.js`).
- If you containerize later, use `gcr.io/distroless/nodejs22-debian13` or `nodejs24-debian13` ([distroless](https://github.com/GoogleContainerTools/distroless)).

### 3.3 Public repo exposure (security, not cost)

- `data/partner-platform-tracker.json` contains a **plaintext `config.pin`**, and this repo is public.
- `website/ops-tracker-data.json` (meta says "Internal · Georgia work orders") is served at `https://leta.repair/ops-tracker-data.json`. It includes an unsalted SHA-256 of the PIN, which can be brute-forced quickly for a short numeric PIN.
- The "PIN gate" in `ops-tracker-auth.js` runs only in the browser.
- **Treat the PIN as compromised.** Rotate it, remove it from the repo, and keep in mind it stays in git history.
- Move tracker data behind Firebase Auth with Firestore rules, or into a private repo.
- Add `gitleaks` to CI so this kind of commit gets caught.

### 3.4 Firebase Blaze traps

- **No hard cap on most services.** Budgets are "alerts-only" and don't "automatically cap… usage or spending". Budget notifications over Pub/Sub can drive "programmatically disabling Cloud Billing" ([GCP budgets](https://docs.cloud.google.com/billing/docs/how-to/budgets)).
- **New spend caps** cover only the Gemini API, Gemini Enterprise Agent Platform, Cloud Run and Cloud Run functions, scoped to one project and one service. When enforced, "any new request… are paused", and "any cost overages are billed as normal" ([spend caps](https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps)). The billing release notes list GA as 2026-10-13 ([release notes](https://docs.cloud.google.com/billing/docs/release-notes)); the spend-caps page itself has no stage label. Firestore, Storage and Scheduler are **not** covered.
- **Artifact Registry is the classic Functions v2 surprise.** Only 0.5 GB is free, and Cloud Run warns you will be charged "for deploying your functions, even when your use of Cloud Run falls within the free tier" ([Cloud Run pricing](https://cloud.google.com/run/pricing)). Run `firebase functions:artifacts:setpolicy`, available in CLI 14+, which by default deletes images older than 1 day ([manage functions](https://firebase.google.com/docs/functions/manage-functions)).
- **Two different free tiers for v2 functions.** The Firebase pricing page shows 2M invocations, 400K GB-s and 200K CPU-s ([Firebase pricing](https://firebase.google.com/pricing)). GCP says v2 functions are billed as Cloud Run request-based services (180k vCPU-s / 360k GiB-s / 2M requests), shared by **all** request-based services and functions on the billing account ([version comparison](https://docs.cloud.google.com/functions/docs/concepts/version-comparison), [Cloud Run pricing](https://cloud.google.com/run/pricing)). Plan with the Cloud Run numbers.
- **firebase-functions v2 defaults to 1 vCPU.** The SDK docstring says "Defaults to 1 for functions with <= 2GB RAM" (in the local `node_modules/firebase-functions/lib/v2/options.d.ts`, v6.6.0). Set `cpu` explicitly for long-running or scheduled functions, or one 2-minute job every 30 minutes uses about 96% of the request-based vCPU-s pool.
- **One free Firestore database per project.** Named databases need billing and get no free quota. On Enterprise edition, the free tier goes to "the first database that is created in a project without a free tier database" ([Firestore pricing](https://cloud.google.com/firestore/pricing), [Enterprise pricing](https://cloud.google.com/firestore/enterprise/pricing)).
- **Firestore writes are the scaling trap for an ingest job.** The quota is 20,000 writes/day ([quotas](https://firebase.google.com/docs/firestore/quotas)). Every 30 minutes that is about **416 document writes per run**, every 60 minutes about 833, and the app shares the same quota. Hash each job payload and write only new or changed documents. Batched writes still count each document as a write. Overage is about $0.09 per 100k writes and $0.03 per 100k reads at regional rates (location-dependent, see [Firestore pricing](https://cloud.google.com/firestore/pricing); medium confidence on the exact regional figures).
- **Firebase Extensions are shutting down.** "Firebase Extensions will shut down on March 31, 2027" ([migration guide](https://firebase.google.com/docs/extensions/migration-best-practices), [extensions FAQ](https://firebase.google.com/docs/extensions/faq-and-troubleshooting)). Don't build new things on "Trigger Email from Firestore".

### 3.5 Azure: Log Analytics, environment meters, billing

- **Logs can be turned off.** ACA supports log destinations Log Analytics, Azure Monitor, or "**Don't save logs**: You can disable the storage of log data… you can still view real-time container logs via the Logs stream". On the CLI that is `--logs-destination none` ([log options](https://learn.microsoft.com/en-us/azure/container-apps/log-options), [CLI reference](https://learn.microsoft.com/en-us/cli/azure/containerapp/env)). The portal flow still offers to create a Log Analytics workspace.
- **If you do use Log Analytics:** "The first 5 GB/month per billing account in this tier are free", then $2.30/GB for Analytics Logs ([Azure Monitor pricing](https://azure.microsoft.com/en-us/pricing/details/monitor/)).
- **New environment meters.**
  - The Retail Prices API lists "Environment Management Hour", "Environment Planned Maintenance Hour" and "Environment Private Endpoint" at **$0.10/hour each (about $73/month)**, effective **2026-09-01** ([Retail Prices API](https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Azure%20Container%20Apps%27%20and%20armRegionName%20eq%20%27eastus%27)).
  - The pricing page says the management meter "applies to the Dedicated plan, private endpoint, and planned maintenance" and that charges are additive ([ACA pricing](https://azure.microsoft.com/en-us/pricing/details/container-apps/)). The billing doc says "private endpoints and planned maintenance are subject to a Dedicated Plan Management charge regardless of whether you use the Consumption or Dedicated plans" ([ACA billing](https://learn.microsoft.com/en-us/azure/container-apps/billing)).
  - **So: use Consumption only, no Dedicated profile, no private endpoint, no planned-maintenance window, and check the first invoice.**
- **Scale-to-zero can be defeated.** The default cooldown is 300 s ([scale app](https://learn.microsoft.com/en-us/azure/container-apps/scale-app)). An uptime pinger every 5 minutes keeps a replica billed at the **active** rate around the clock, about $15/month after the grant (§4).
- **Account and card requirements.**
  - The Azure free account needs a phone number plus a credit or debit card "for identity verification". You get $200 of credit for 30 days, and then you must "move to pay-as-you-go pricing… otherwise… your account and services will be disabled" ([Azure free account](https://azure.microsoft.com/en-us/pricing/purchase-options/azure-account)).
  - Azure for Students gives $100 with "No credit card required" ([students](https://azure.microsoft.com/en-us/free/students)).
  - A spending limit exists only on credit-based offers and "isn't available for… pay-as-you-go" ([spending limit](https://learn.microsoft.com/en-us/azure/cost-management-billing/manage/spending-limit)).
- **Budgets alert, they don't stop anything.** Go to Subscription → Budgets → Add, with monthly reset, up to 5 thresholds (actual or forecasted), and optionally an action group. "Resources aren't affected, and your consumption isn't stopped." Data lags 8–24 hours ([budgets tutorial](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets)). Suggested setup: a $1 budget with actual-cost thresholds at 50% and 100%, plus a 100% forecast threshold.

### 3.6 CI supply chain

- Pin every third-party action to a full commit SHA. The Trivy advisory says: "Pin GitHub Actions to full, immutable commit SHA hashes" ([Trivy advisory](https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23)). The earlier tj-actions compromise is [CVE-2025-30066 (CISA)](https://www.cisa.gov/news-events/alerts/2025/03/18/supply-chain-compromise-third-party-github-action-cve-2025-30066).
- Since 2025-08-15, GitHub's allowed-actions policy can **enforce** SHA pinning ([changelog](https://blog.github.com/changelog/2025-08-15-github-actions-policy-now-supports-blocking-and-sha-pinning-actions/)). Because this is a personal-account repo, set it in the repo's Actions settings.
- Use gitleaks-action **v3**, since v2 needs Node 20, which runners no longer have. Or run the MIT `gitleaks` CLI directly, which avoids the EULA and the org license key if the repo ever moves to an organization ([gitleaks-action](https://github.com/gitleaks/gitleaks-action)).
- The Firebase Hosting GitHub setup (`firebase init hosting:github`) stores a **service-account JSON key** as a GitHub secret ([Hosting GitHub integration](https://firebase.google.com/docs/hosting/github-integration)). Prefer Workload Identity Federation (OIDC) instead.

---

## 4. Option comparison: small backend + scheduled ingest

**Workload assumptions:**
- **API:** a small HTTP service, 0.25 vCPU / 0.5 GiB, minimum instances 0, about 2 billable hours/day (60 h/month), about 20k requests/month.
- **Ingest:** 0.25 vCPU / 0.5 GiB, 2 minutes per run, every 30 minutes (1,440 runs/month) or every 60 minutes (720 runs/month), using a 30-day month.
- **Unit math:** one replica-hour = 900 vCPU-s + 1,800 GiB-s. The ingest uses 43,200 vCPU-s / 86,400 GiB-s per month at a 30-minute cadence, and 21,600 / 43,200 at 60 minutes. The API uses 54,000 vCPU-s / 108,000 GiB-s.

| | **(A) ACA app + ACA Job (cron), plus GCP WIF to Firestore** | **(B) Cloud Run service + Cloud Run Job + Cloud Scheduler** | **(C) Firebase scheduled functions only** |
|---|---|---|---|
| **Free pool used** | One per-subscription grant: 180k vCPU-s / 360k GiB-s / 2M requests ([ACA billing](https://learn.microsoft.com/en-us/azure/container-apps/billing)). Jobs bill at the active rate on the same meters. The doc says "free during each calendar month, per subscription" for those meters but does not single out jobs, so the grant is implied for jobs. | Service: request-based tier, 180k / 360k / 2M. **Job: separate Jobs tier, 240k vCPU-s / 450k GiB-s.** Jobs are billed instance-based with a 1-minute minimum per instance ([Cloud Run pricing](https://cloud.google.com/run/pricing)). | Request-based Cloud Run tier, 180k / 360k / 2M, **shared with all ~14 existing v2 functions** ([version comparison](https://docs.cloud.google.com/functions/docs/concepts/version-comparison)). |
| **Usage at 30-min cadence** | API + job = 97,200 vCPU-s (**54%**) and 194,400 GiB-s (**54%**), with 20k requests (1%). | Service: 54,000 vCPU-s (**30%**) and 108,000 GiB-s (30%). Job: 43,200 vCPU-s (**18%** of 240k) and 86,400 GiB-s (**19%** of 450k). | At 0.25 vCPU / 512 MiB: 43,200 vCPU-s (24%) and 86,400 GiB-s (24%), plus the API's 30%. **At the SDK default of 1 vCPU: 172,800 vCPU-s (96%) for the job alone.** |
| **Usage at 60-min cadence** | 75,600 vCPU-s (**42%**) and 151,200 GiB-s (42%). | Job: 21,600 vCPU-s (9%) and 43,200 GiB-s (10%). | 21,600 vCPU-s (12%) at 0.25 vCPU, or 86,400 (48%) at the 1-vCPU default. |
| **Scheduler cost** | Built-in cron in ACA Jobs (UTC), $0 ([ACA jobs](https://learn.microsoft.com/en-us/azure/container-apps/jobs)). | 1 Cloud Scheduler job out of 3 free per billing account ([Scheduler pricing](https://cloud.google.com/scheduler/pricing)). | 1 Scheduler job per `onSchedule` function, same 3 free ([schedule functions](https://firebase.google.com/docs/functions/schedule-functions)). |
| **Registry** | GHCR public image: $0 ([Packages billing](https://docs.github.com/en/billing/concepts/product-billing/github-packages)). Pulling a *private* GHCR image needs stored registry credentials (a PAT); ACR Basic ($5.07/mo) is the managed-identity path. The ACA registry-auth details are **(unverified)** in this pass. | Artifact Registry: 0.5 GB free, then about $0.10/GB-mo, same-region pull free ([AR pricing](https://cloud.google.com/artifact-registry/pricing)). | Same as B, through gcf-artifacts. Needs a cleanup policy. |
| **Logs** | Set `--logs-destination none`, or keep under 5 GB of Log Analytics: $0. | Cloud Logging: first 50 GiB per project per month free ([GCP free features](https://docs.cloud.google.com/free/docs/free-cloud-features)). | Same as B. |
| **Identity to Firestore** | GCP WIF with an Azure provider. The official doc covers only Azure **VMs** (IMDS), so ACA's managed-identity endpoint needs an executable-sourced credential or a custom token supplier ([WIF other clouds](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-other-clouds)). | Native Application Default Credentials through the service account. No keys and no federation hop. | Native. |
| **Expected monthly cost** | **$0**. Worst case, if the API never scales to zero (768 replica-hours), about **$15.30**. With min replicas = 1 and mostly idle, about **$5** (whether the grant offsets idle meters is **unverified**). | **$0**, plus a few cents if Artifact Registry goes over 0.5 GB. | **$0** if `cpu` is set explicitly. A few dollars if left at 1 vCPU and the API grows. |
| **Complexity** | High: two clouds, two IAM systems, an Entra app registration, a WIF pool and provider, a custom credential source, Bicep or Terraform for both. | Medium-low: one project, one IAM, a Dockerfile, `gcloud run jobs` or Terraform, GitHub OIDC to GCP. | Low: a few lines of `onSchedule`, no containers. |
| **Stability** | Medium. Cross-cloud token exchange adds failure points (token audience, tenant, clock skew, IAM bindings), and there are two bills and two outage domains. | High. Same region and project as Firestore, and Job retries are built in. | High, but function timeouts and the CPU defaults apply, and it is coupled to `firebase deploy`. |
| **Learning value for an Azure/DoD DevSecOps job** | High for Azure itself: ACA, managed identity, OIDC, Key Vault, Bicep, Cost Management. But ACA in Azure Government is only FedRAMP High / **IL2**, while AKS, ACR and Key Vault go to IL5/IL6 ([Azure Gov scope](https://learn.microsoft.com/en-us/azure/azure-government/compliance/azure-services-in-fedramp-auditscope)), so DoD IL4+ work will mostly be AKS. | Medium-high and cloud-agnostic: containers, distroless, Trivy, cosign, OIDC, IaC and scheduled jobs all transfer directly to AKS and ACA. | Low. |

**Verdict.** Use **B for production**. It is the only option where the ingest job runs in its own free pool, needs no cross-cloud credentials, and sits next to the data.

Run **A as a learning lab**:
- Deploy the same container image to ACA with Bicep and GitHub OIDC, a Key Vault reference, logs set to "none" and a $1 budget.
- Point the lab at a **separate GCP "lab" project**. Each project gets its own free (default) Firestore database, so you can practise WIF without touching the production write quota.

Use **C** only as a stopgap if the ingest code must ship this week. If you do, set `cpu` and `memory` explicitly.

---

## 5. Static hosting comparison (for this repo's deploy cadence)

The site is about 650 KB of HTML, CSS and JS in `website/`, with roughly 180–600 pushes a month while the tracker automation is active.

| | Netlify Free (credit-based) | Netlify Legacy Free | Cloudflare **Workers static assets** | Cloudflare Pages (Git builds) | Firebase Hosting (existing Blaze project) |
|---|---|---|---|---|---|
| **Deploy metering** | **15 credits per production deploy** out of 300/month ([N2](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/)) | 300 build-min/month hard limit ([legacy](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-legacy-plans/legacy-pricing-plans/)) | None for `wrangler deploy` from Actions. Workers Builds, if used, gives 3,000 min/month ([Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/)). No documented deploy-count limit **(unverified)**. | **500 builds/month**, 1 at a time ([Pages limits](https://developers.cloudflare.com/pages/platform/limits/)). Whether Direct Upload counts is **(unverified)**. | No deploy-count limit documented **(unverified)**. Retained releases count toward storage, and you can cap retention ([Hosting quotas](https://firebase.google.com/docs/hosting/usage-quotas-pricing)). |
| **Bandwidth and requests** | 20 credits/GB and 2 credits per 10k requests | 100 GB/month | "Requests to static assets are free and unlimited" ([Workers static assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)) | "requests to static assets are free and unlimited" ([Pages pricing](https://developers.cloudflare.com/pages/functions/pricing/)) | 10 GB storage and 360 MB/day transfer free, then $0.026/GB stored and **$0.15/GB** transferred ([Firebase pricing](https://firebase.google.com/pricing)) |
| **When a limit is hit** | **Whole team paused**, "Site not available", no top-up possible on Free ([N3](https://docs.netlify.com/manage/accounts-and-billing/billing/resume-paused-projects/)) | Hard limit | Not applicable for static assets. The 100k requests/day limit applies only to requests that run Worker script ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)). | Builds blocked | Blaze just bills, nothing pauses. On Spark, sites are "disabled" after a grace period ([Hosting quotas](https://firebase.google.com/docs/hosting/usage-quotas-pricing)). |
| **File limits** | — | — | 20,000 files per version, 25 MiB per file ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)) | 20,000 files, 25 MiB per file ([Pages limits](https://developers.cloudflare.com/pages/platform/limits/)) | — |
| **Custom apex domain** | Current setup | Current setup | Requires "An active Cloudflare zone", meaning nameservers move to Cloudflare ([Workers custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)) | Apex requires a Cloudflare zone ([Pages custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/)) | DNS records at the current registrar |
| **Vendor direction** | — | No sunset announced | "If you are starting a new project, use Workers instead of Pages" ([Workers best practices](https://developers.cloudflare.com/workers/best-practices/workers-best-practices/), [CF blog, Apr 2025](https://blog.cloudflare.com/full-stack-development-on-cloudflare-workers/)) | Maintained, but new investment goes to Workers | — |
| **Fit for 6–20 pushes/day** | ❌ | ⚠️ | ✅ | ⚠️ (500/month) | ✅ |

**Porting notes:**
- The `auth.leta.repair` host-based rewrite and the security headers in `netlify.toml` need equivalents:
  - On Cloudflare, use a Rule or a tiny Worker, and check `_headers` support **(unverified)**.
  - On Firebase, use a second Hosting site or target plus `headers` in `firebase.json`.
- Deploy from GitHub Actions with OIDC rather than long-lived tokens or JSON keys.

**Recommendation:**
1. Remove the tracker from the static deploy path, as in §3.1 and §3.3.
2. Host on **Cloudflare Workers static assets**. It is truly $0 at any traffic level with no pause risk, at the cost of moving DNS to Cloudflare.
3. If you would rather not move DNS, use **Firebase Hosting** in the existing project. It is $0 at this size and bills rather than pauses.
4. Keep Netlify only if the team turns out to be Legacy *and* deploys drop to roughly a few per week.

---

## 6. App-services price sheet (US)

### Stripe

| Item | Price | Source | Note |
|---|---|---|---|
| Domestic online card | 2.9% + 30¢ | [Stripe pricing](https://stripe.com/pricing) | |
| International card / currency conversion | +1.5% / +1% | [Stripe pricing](https://stripe.com/pricing) | |
| Manually entered card | +0.5% | [Stripe pricing](https://stripe.com/pricing) | |
| ACH Direct Debit | 0.8%, capped at $5 | [Stripe pricing](https://stripe.com/pricing) | |
| Disputes | $15 when received. **Another $15 "dispute countered fee"** if you respond manually (refunded if you win). $15 to appeal. | [Stripe pricing](https://stripe.com/pricing) | ⚠️ The countered fee is new; its start date is **(unverified)** |
| Instant Payouts (own account) | 1.5%, minimum 50¢ | [Stripe pricing](https://stripe.com/pricing) | |
| Stripe Checkout | "Included with Payments", no extra fee. Optional custom domain $10/month. | [Stripe pricing](https://stripe.com/pricing) | |
| Stripe Billing (subscriptions) | Pay-as-you-go **0.7% of Billing volume**. Monthly plans start at $620/month on an annual contract. | [Billing pricing](https://stripe.com/billing/pricing) | |
| Invoicing | 0.4% per paid invoice (Starter) | [Stripe pricing](https://stripe.com/pricing) | |
| Stripe Tax | 0.5% (no-code), or $0.50 per API transaction where you are registered | [Stripe pricing](https://stripe.com/pricing) | |
| Connect, "Stripe handles pricing" | Included with Payments | [Connect pricing](https://stripe.com/connect/pricing) | |
| Connect, "You handle pricing" (marketplace) | **$2 per monthly active account** (active means it received a payout that month), plus **0.25% + 25¢ per payout** | [Connect pricing](https://stripe.com/connect/pricing) | |
| Connect cross-border payouts | From 0.25% of payout volume | [Connect pricing](https://stripe.com/connect/pricing) | |
| Connect account types | Standard, Express and Custom are now labelled as legacy ("applies only to platforms that already use legacy connected account types"). New platforms should use the **Accounts v2** API or v1 with controller properties. | [Connect accounts](https://docs.stripe.com/connect/accounts) | ⚠️ changed 2025–26 |

### Transactional email

| Provider | Free tier | Source | Note |
|---|---|---|---|
| Resend | 3,000 emails/month, 100/day, 3 domains. Pro is $20/month for 50k. | [Resend pricing](https://resend.com/pricing) | ⚠️ previously 1 domain |
| Brevo | 300 emails/day, free forever. Starter from $9/month. | [Brevo pricing](https://www.brevo.com/pricing/) | Medium confidence: the page renders with JavaScript, so figures come from Brevo-domain search snippets |
| SendGrid | **No free plan.** Twilio is "retiring its Free Email API and Free Marketing Campaigns plan starting May 27, 2025". New accounts get a 60-day trial at 100/day. Essentials from $19.95/month. | [SendGrid changelog](https://www.twilio.com/en-us/changelog/sendgrid-free-plan), [email pricing](https://www.twilio.com/en-us/pricing/email-api) | ❌ the free plan is gone |
| Firebase "Trigger Email from Firestore" | No per-email fee. Requires Blaze and your own SMTP provider. | [extension page](https://extensions.dev/extensions/firebase/firestore-send-email) | ⚠️ Extensions shut down 2027-03-31 ([migration](https://firebase.google.com/docs/extensions/migration-best-practices)) |
| Amazon SES (fallback) | $0.10 per 1,000. New accounts start on Essentials ($0.16 per 1,000) from 2026-07-21. | [SES pricing](https://aws.amazon.com/ses/pricing/) | ⚠️ changed 2026 |

### SMS vs push

| Item | Price | Source |
|---|---|---|
| Twilio US SMS (10DLC, toll-free or short code) | **$0.0083 per segment**, plus carrier fees, for example AT&T $0.0035, T-Mobile $0.0045, Verizon $0.005. Failed messages $0.001. | [Twilio US SMS](https://www.twilio.com/en-us/sms/pricing/us) |
| Twilio numbers | Local $1.15/month, toll-free $2.15/month | [Twilio US SMS](https://www.twilio.com/en-us/sms/pricing/us) |
| A2P 10DLC fees | The product page shows the older figures: Standard brand $44, Low-volume or Sole Prop $4, campaign vetting $15, $1.50–$10 per campaign per month. Twilio's help center says the TCR raised fees on **2025-08-01**: Sole Prop and Low-Volume brand **$4.50**, Standard brand **$46** (including $41.50 secondary vetting), campaign vetting **$15**, monthly $1.50 (low-volume mixed), $2 (Sole Prop) or $10 (Standard). | [Twilio 10DLC](https://www.twilio.com/en-us/phone-numbers/a2p-10dlc), [help article](https://help.twilio.com/articles/1260803965530). The help page returned 403, so its figures come from the search snippet (medium confidence). |
| Toll-free verification | Requires a paid (non-trial) account. Whether verification is free is **(unverified)**. | [toll-free onboarding](https://www.twilio.com/docs/messaging/compliance/toll-free/console-onboarding) |
| Firebase Cloud Messaging | "No-cost" | [Firebase pricing](https://firebase.google.com/pricing) |
| Firebase Auth phone SMS | Blaze only. US $0.01 per SMS. "The first ten SMS that you send per day are not billed". | [Firebase pricing](https://firebase.google.com/pricing), [Auth limits](https://firebase.google.com/docs/auth/limits) |

### Firebase Auth

| Item | Value | Source |
|---|---|---|
| With the Identity Platform upgrade | 0–50,000 MAU free (Tier 1), then $0.0055/MAU for 50k–100k. SAML/OIDC: 50 MAU free. | [Identity Platform pricing](https://cloud.google.com/identity-platform/pricing) |
| Spark plan | "a new limit of 3,000 daily active users (DAUs)" (changed in 2025–26) | [Auth docs](https://firebase.google.com/docs/auth#identity-platform), [Auth limits](https://firebase.google.com/docs/auth/limits) |
| Blaze without the upgrade | No MAU cap is shown. Treated as unlimited, but this is **(unverified)**. | [Firebase pricing](https://firebase.google.com/pricing) |

### Search

| Option | Free tier and price | Source | Note |
|---|---|---|---|
| Plain Firestore queries | Within the Firestore daily quotas. No native full-text search on Standard edition. | [Firestore pricing](https://cloud.google.com/firestore/pricing) | Good enough for filtering by trade, region and date with composite indexes |
| Firestore text search | "Text search requires a Firestore Enterprise edition database." The release notes list GA on 2026-10-19; the docs page shows no stage label. | [Firestore search](https://firebase.google.com/docs/firestore/solutions/search), [release notes](https://docs.cloud.google.com/firestore/docs/release-notes) | ⚠️ new in 2026. A second (Enterprise) database would **not** get the free tier while (default) holds it. |
| Algolia Free | 10K search requests/month, 50K records, 20 indices. Grow plan: $0.50 per extra 1K searches. | [Algolia pricing](https://www.algolia.com/pricing) | ⚠️ the record allowance changed (older figure not verified) |
| Typesense Cloud | Free allowance is "your first 720 hours and 10GB of bandwidth… once for the lifetime of your account", then hourly cluster pricing | [Typesense pricing](https://cloud.typesense.org/pricing), [free tier FAQ](https://cloud-help.typesense.org/article/how-does-the-free-tier-work) | Not a recurring free tier. Self-hosting is free (license **unverified**) plus the cost of a VM. |

**Early-stage recommendation:**
- Payments: Stripe Connect on the "you handle pricing" model with Accounts v2.
- Notifications: FCM push by default, and email through the Resend API called directly from a function, not the deprecated extension.
- SMS: add it only when needed. The first year costs about $20 one-time ($4.50 brand + $15 vetting), plus about $3/month for the number and campaign, plus about $0.012 per message with carrier fees.
- Search: start with plain Firestore queries. Add Algolia Free when keyword search is actually needed.

---

## 7. Recommendation

### Final stack

| Layer | Choice | Monthly cost | Why |
|---|---|---|---|
| Static site | **Cloudflare Workers static assets** via `wrangler deploy` from GitHub Actions. Fallback: Firebase Hosting. | $0 | No deploy metering and free unlimited static requests ([CF static assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)), so no pause risk |
| Tracker data | Move out of the static site into **Firestore behind Auth and rules**. Interim: `[skip netlify]` plus single-commit pushes. | $0 | Fixes both the deploy burn and the data exposure |
| CI/CD | **GitHub Actions** (public repo, so standard runners are free). Drop the ADO alternative. | $0 | [GH Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions). ADO public projects are retiring and its free grant now needs a pay-as-you-go subscription. |
| Functions | Keep Firebase Functions. **Move to nodejs22 or 24 now**, set explicit `cpu`, run `functions:artifacts:setpolicy`. | $0 | Node 20 is decommissioned; Artifact Registry is the common surprise bill |
| Backend + ingest | **Option B**: Cloud Run service (request-based, min 0) + Cloud Run Job + 1 Cloud Scheduler job in the existing project (us-east1) | $0 | The job uses about 18% of the separate Jobs free tier, credentials are native, and it is the same failure domain as the data |
| Registry | Artifact Registry for Cloud Run (0.5 GB free, with a cleanup policy). GHCR public images for the lab and portfolio. | $0 – $0.10 | [AR pricing](https://cloud.google.com/artifact-registry/pricing), [Packages billing](https://docs.github.com/en/billing/concepts/product-billing/github-packages) |
| Azure lab | ACA app + ACA Job (Consumption only), `--logs-destination none`, GHCR public image, Bicep, GitHub OIDC, Key Vault Standard, a $1 budget, and WIF into a **separate GCP lab project** | $0 (Key Vault costs fractions of a cent) | Hands-on with Azure-native tooling at no production risk |
| Local K8s | kind or k3d + Helm + Argo CD | $0 | Closest to AKS, which is what DoD IL4/IL5 workloads use |
| IaC | **OpenTofu** (MPL) with a GCS backend for production and Azure Storage for the lab, plus native state encryption. Bicep for the Azure lab. HCP Terraform Free (500 resources, 1 concurrent run) is optional. | about $0 (backend storage cost **unverified**, expected to be cents) | Avoids the BUSL/IBM license question. [OpenTofu encryption](https://opentofu.org/docs/language/state/encryption/), [HCP TF](https://developer.hashicorp.com/terraform/cloud-docs/overview) |
| Secrets | GCP Secret Manager for production (6 active versions and 10k accesses/month free, per [GCP free features](https://docs.cloud.google.com/free/docs/free-cloud-features)). Key Vault in the lab. OIDC everywhere, with no JSON keys. | $0 | |
| SAST | SonarQube Cloud Free (unlimited public projects) + Semgrep CE or **Opengrep** | $0 | Be aware of the Semgrep rules license |
| Supply chain | gitleaks CLI or action v3, Trivy (action ≥ 0.35.0, **SHA-pinned**), Checkov, Cosign keyless signing, SHA-pin enforcement policy | $0 | Trivy compromise in March 2026 |
| Observability | Cloud Logging (50 GiB/project free) + **Grafana Cloud Free** through OpenTelemetry | $0 | 14-day retention, so don't treat it as an archive |
| Guardrails | GCP budget at $1/$5/$10 with alerts, plus Cloud Run spend caps. Azure $1 budget. | $0 | Budgets alert but don't stop spending on either cloud |
| **Total** | | **$0 expected; under $5 worst case** | Excludes Stripe and Twilio usage fees and the domain renewal |

### Changes from the PDF

1. **Hosting: lead with Cloud Run (B) for production and use ACA as the lab.** The PDF lists ACA first. The data lives in Firestore, and GCP's Azure WIF guide covers only VMs, so ACA needs a custom credential source. Cloud Run Jobs also get their own free tier.
2. **Static hosting needs a decision the PDF doesn't cover.** Netlify Free on credits is unworkable at the current push cadence. Move hosting, or at least stop tracker-driven production deploys.
3. **CI/CD: GitHub Actions only.** ADO public projects are retiring, the free grant now requires a pay-as-you-go subscription, and the parallelism-request process is ambiguous.
4. **Registry: ACR Basic is not needed.** It costs $5.07/month even when idle. GHCR public and Artifact Registry are free at this scale. Consider ACR only if the lab needs managed-identity pulls of private images.
5. **SAST: Semgrep "OSS" is now engine-only OSS.** Use Opengrep or accept the rules license.
6. **Supply chain: same tools, but pin actions by SHA, use gitleaks-action v3, and use trivy-action ≥ 0.35.0.**
7. **IaC: prefer OpenTofu.** "HCP Terraform Free, 500 resources" is still true, but the legacy plan ended on 2026-03-31 and the free tier allows 1 concurrent run.
8. **Add the items the PDF leaves out:**
   - Node 22/24 for Functions
   - the Artifact Registry cleanup policy
   - explicit `cpu` on v2 functions
   - a Firestore write budget for the ingest job (write only changed documents)
   - GCP spend caps
   - avoiding the Firebase Extensions deprecation (SendGrid's free plan is also gone)

### Immediate actions, in order

1. Check the Netlify plan under *Usage & billing*. Add `[skip netlify]` to tracker commits now.
2. Rotate the tracker PIN and remove it and the internal data from the public repo and site.
3. Bump Functions to nodejs22 or 24, set `cpu`, run `firebase functions:artifacts:setpolicy`, and redeploy.
4. Create GCP and Azure budgets, and a Cloud Run spend cap.
5. Pin all GitHub Actions by SHA and add gitleaks, Trivy and Checkov to CI.
