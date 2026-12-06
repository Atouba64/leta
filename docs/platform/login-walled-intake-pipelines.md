# Login-Walled Platforms, Email Intake & Chrome Clipper Pipelines

This guide documents exactly how Leta brings work orders from **email dispatches** and **login-walled platforms** (Field Nation, WorkMarket, Barrister Global Services, ServiceLive, etc.) to Leta's web platform (`leta.repair`) and native iOS/Android apps — **legally, profitably, and without triggering platform bans or credential risk**.

---

## 1. Strict Compliance Guardrail (Why No Auto-Login Bots)

Per [`aggregation-policy.md`](./aggregation-policy.md):

- **Never** store third-party passwords, session cookies, or MFA tokens in Leta servers or scripts.
- **Never** run headless browsers (Puppeteer/Playwright), scrapers, or auto-bid bots behind login walls (`fieldnation.com`, `workmarket.com`, `indeed.com`, `linkedin.com`).
- Automated ingestion (`services/aggregator`) stays strictly restricted to sanctioned public APIs & feeds (USAJOBS/SAM.gov, Greenhouse, Lever, Adzuna, RSS).

---

## 2. The Two Legal Intake Pipelines Built in This Repo

When you (Leta's founder or dispatch team) receive legitimate work orders via **email** or view them in **Chrome** under your authorized company/partner account, Leta provides two human-triggered intake pipelines:

### Pipeline A — Chrome MV3 Work-Order Clipper (`integrations/chrome-clipper/`)

1. **Trigger (Human in Chrome):** You are logged into your email (Gmail/Outlook) or an authorized partner/Service Company work-order tab (Barrister, WorkMarket Company Portal, Field Nation Service Company, direct MSP portal). Highlight the ticket scope (or leave the tab open) and click the **Leta Work-Order Clipper** icon.
2. **Automated Extraction (`@leta/core`):**
   - Uses the exact same `@leta/core` `parseTicketText()`, `inferSkills()`, and `parseLocation()` engine shared with `leta.repair` and `mobile/`.
   - **Auto-redacts** customer site phone numbers and email addresses by default so proprietary site POC details never appear on public boards before a tech is hired.
   - Calculates **Leta Dispatch Margin**: you enter what the partner/client pays Leta (e.g. `$200` flat or `$75/hr`) and set Leta's margin (default **25%**, i.e. `$150` tech payout / `$50` Leta spread).
3. **One-Click Staff Intake (`leta.repair/staff/#publish/<clip>`):**
   - Opens Leta's Staff Console `#publish` module prefilled with title, redacted scope, location/ZIP, skills, requirements, and net tech payout (`applyMode: 'leta'`).
   - Also provides a **Copy Tech SMS Pitch** button for immediate outbound text/call dispatch (`(470) 252-6681`).

### Pipeline B — Email Triage + Direct Client Import (`integrations/openclaw/` & Portal Import)

1. **Automated Extraction:**
   - **OpenClaw (`integrations/openclaw/`):** Forward or paste partner dispatch emails (e.g. Barrister email WOs) into the `barrister-email-triage` skill on Ubuntu to normalize WO #, SLA, scope, and pay while keeping POC contact masked (`poc_only`).
   - **Portal Import (`/app/client/#import` & mobile Client Import tab):** Paste raw work-order text, CSV exports (`importCsv`), or Schema.org JSON (`importJson`) directly into Leta drafts.
2. **Where Techs Volunteer:**
   - Once published with `applyMode: 'leta'`, the gig immediately appears on `leta.repair/jobs.html`, the native **iOS/Android apps**, signed-in tech Home recommendations, and the **daily personalized tech email digest** (`services/aggregator/src/alerts/daily-digest.js`).

---

## 3. Platform-by-Platform Matrix: What Automates vs. Where Employees Intervene

| Platform / Source | Account Type | Can We Auto-Sync? | Automated Pipeline | Where Leta's 3 Employees MUST Intervene | Monetization Path |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Barrister Global Services** | Email + Phone Dispatch Partner | Scope parsing only (OpenClaw + Chrome Clipper) | Email / browser tab -> Leta Clipper / OpenClaw triage -> `#publish` (`applyMode: 'leta'`) with POC redacted | **1.** Confirm payout vs Leta margin and hit Publish.<br>**2.** Hire applicant on Leta (or call/SMS local tech from `(470) 252-6681`).<br>**3.** Relay IVR/check-in codes and site POC post-hire; return deliverables/sign-off email to Barrister dispatch; collect payout & pay tech. | **20–30% Managed Dispatch spread** (Leta bills partner / receives partner payout, pays 1099 tech). |
| **Field Nation / WorkMarket** | **Service Company** (Authorized Multi-Tech Provider Account) | No API scraping without partner contract | View open/routed WO in Chrome -> **Leta Clipper** calculates FN/WM fee + Leta margin -> `#publish` (`applyMode: 'leta'`) | **1.** Confirm upstream buyer permits subcontracting/Service Company dispatch (always honor marketplace NDA/subcontract rules).<br>**2.** Select hired Leta tech -> manually **Assign Tech** inside your FN/WM Service Company dashboard so mobile check-in, COI, and deliverables flow cleanly.<br>**3.** Verify deliverables sign-off before releasing Leta tech payout. | **20–25% Company Dispatch spread** (after FN 10%–13.9% fee or WM 0% fee). |
| **Field Nation / WorkMarket** | **Individual Tech Account** (Personal) | No — ToS forbids credential sharing or re-brokering personal WOs | Show as **`external_guided`** / **Launchpad** onboarding checklist + **Paste-a-Ticket Calculator** (`mobile/` & web) | **Zero manual brokering.** Techs calculate net take-home profit in Leta, complete onboarding checklist in Launchpad, and apply under their own FN/WM account. | **Leta Verified (\$39 one-time)** + **Tech Pro (\$12/mo)** subscriptions from sticky daily utility. |
| **Direct MSP / Customer Email** | Direct Client Relationship | Text / CSV / JSON Import + Clipper | Forwarded email -> Chrome Clipper or `/staff/#publish` | **1.** Quote customer (include Leta 20–30% margin or client **Business \$79/mo / \$29 Boost**).<br>**2.** Hire vetted tech (`updateApplication` -> unlocks phone/email on both sides).<br>**3.** Confirm completion & invoice customer. | **20–30% Dispatch margin** or **Client Subscription (\$79/mo) + Job Boost (\$29)**. |
| **Public Boards (SAM.gov, Greenhouse, Lever, RSS, Adzuna)** | Public / API | **Yes — 100% automated** (`services/aggregator`) | Scheduled ingest -> Firestore `jobs` -> adaptive search + daily email digest | Only periodic keyword/source quality review (`staff/#sources`). | Drives tech traffic -> converts to **Tech Pro**, **Verified**, and **Bid Desk (\$49/mo)**. |

---

## 4. What CANNOT Be Automated (Explicit Boundaries)

These steps **always** require a human Leta employee (cannot and must not be automated):

1. **Logging into third-party portals:** Passing OAuth/MFA/CAPTCHA gates programmatically or storing personal marketplace passwords is prohibited and brittle.
2. **Upstream Portal Check-In / Deliverable Uploads & Client Bridges:** Platforms like Barrister and enterprise MSAs use phone IVR check-in/out or proprietary closeout portals. An employee (liaison) checks deliverables from the Leta tech and submits upstream sign-off until volume justifies formal partner API integration.
3. **Price / Counter-Offer Negotiation & Risk Triage:** Multi-visit troubleshooting scopes, parts shipping delays, or underpriced tickets require human negotiation on pay or scope exceptions before committing a tech.
4. **Vetting & Payout Disputes:** Reviewing ID, GL Insurance (COI), and approving `Leta Verified` badges (`staff/#techs`), plus resolving no-shows or missing deliverable photos before releasing 1099 payouts.
