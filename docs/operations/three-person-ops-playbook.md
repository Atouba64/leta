# Leta 3-Person Operations & Monetization Playbook

Designed specifically for Leta's **3-person operating team** so you maximize dispatched revenue per labor hour and avoid enterprise tool sprawl.

---

## 1. Honest Tooling Audit: Do We Need a Ticketing System or CSPM?

**Short answer: No CSPM tool, and no heavy standalone ticketing system (Jira / Zendesk / ServiceNow).**

### Why skip CSPM (Cloud Security Posture Management)?
- CSPM products (Wiz, Prisma, CrowdStrike Cloud, etc.) are built for large teams managing hundreds of VMs, Kubernetes clusters, VPCs, and IAM roles.
- Leta runs on **serverless Firebase Auth, Firestore, Cloud Functions v2 (`functions/`), Netlify static hosting, and one containerized aggregator (`services/aggregator`)**.
- What Leta actually needs is already built into the repo at **\$0 extra SaaS cost**:
  - Strict `firestore.rules` + server-only Cloud Functions writes + custom-claim RBAC (`staffInvite`, `staffUpdate`).
  - Fail-closed Firebase Auth email lookup (`services/aggregator/src/alerts/auth-emails.js`) & SSRF protection (`safe-fetch.js`).
  - Automated CI secret scanning (`.gitleaks.toml`), static checks (`npm run site:check`), and production bundle audit (`check-bundle.mjs`).

### Why skip heavyweight ticketing SaaS (Zendesk / Jira)?
- With 3 employees, paying per-seat ticketing software creates busywork ("triaging tickets about tickets") instead of filling contracts and earning margin.
- **Leta already has lightweight Firestore support threads (`staff/#support`)** as an async fallback in web & mobile, AND **our primary dispatch channel should be direct Phone/SMS + Email + OpenClaw AI Bot**:
  - **Voice & SMS Dispatch Line:** **`(470) 252-6681`** (`tel:+14702526681`)
  - **Email:** **`support@leta.repair`** / **`techs@leta.repair`**
  - **AI Triage / Support Bot:** OpenClaw web chat widget (`leta.repair/contact.html`) + WhatsApp/Telegram liaison copilot (`integrations/openclaw/`)

---

## 2. How Techs Discover & Volunteer for Contracts (Dual Funnel)

### Channel 1 — Self-Serve Web (`leta.repair`) & Native iOS/Android Apps (`mobile/`)
- **Smooth Sign-Up & Identity Capture:** Sign-up (`(auth)/sign-up.tsx` & web auth) captures **role (`1099 Technician` vs `Client`)**, **phone number**, **home state**, **ZIP code**, and **top skills**.
- **Personalized Home Feed:** `recommendedJobsForProfile()` ranks local ZIP/state gigs, matching skills, and **`Apply in Leta`** contracts right at the top.
- **Zero-Dead-End Adaptive Search (`packages/core/src/filters.js` + `search.js`):** Searches typed by techs—even ZIP codes (`24541`, `303`), tool/hardware names (`crimper`, `punchdown`, `verifone`, `toast`, `unifi`, `fluke`, `ladder`), full state names, conversational phrases, or minor typos (`len >= 5`)—adaptively return ranked results.

### Channel 2 — Daily Personalized Tech Emails + Direct Phone/Bot Response (`services/aggregator/src/alerts/daily-digest.js`)
- Runs daily against active `field_tech` profiles (`role == 'field_tech'`, `accountStatus != 'suspended'`, `notificationPrefs.job_alerts !== false`).
- Matches open 1099 opportunities using the exact same `recommendedJobsForProfile()` ranker and emails via Resend (strictly verifying email from Firebase Auth).
- **Every daily digest email gives the technician 3 instant ways to take a gig:**
  1. Click to apply directly on `leta.repair` or open in the Leta iOS/Android app.
  2. **Reply directly to the email (`support@leta.repair`)** with their availability and rate.
  3. **Call or text `(470) 252-6681`**, or message Leta's AI support bot on `leta.repair/contact.html`.

---

## 3. Daily 3-Person Team Workflow (Prioritizing Revenue)

| Seat | Core Ownership | Morning Routine (8:00–10:00 AM ET) | Daytime Dispatch & Monetization Loop |
| :--- | :--- | :--- | :--- |
| **1. Founder / Dispatch Lead** | Partner work orders, pricing margin, key accounts | **1.** Check Barrister / partner / direct client emails + portals in Chrome.<br>**2.** Clip qualified tickets using **Leta Chrome Clipper** (`integrations/chrome-clipper/`), verify POC redaction & **20–30% Leta spread**, publish via `/staff/#publish`. | Close **Business (\$79/mo)** and **Job Boost (\$29)** clients; negotiate counter-offers on high-value managed dispatches; maintain partner relationships (Barrister, MSPs). |
| **2. Dispatch Coordinator** | Fast tech placement, phone/SMS & email replies | **1.** Run or verify morning **Daily Tech Digest** (`daily-digest.js`).<br>**2.** Review inbound email replies (`support@leta.repair`), bot handoffs, and **`(470) 252-6681`** voicemails/texts. | For urgent same-day WOs: open `/staff/#techs`, filter by state/skills, click technician **Phone / Email** links to confirm availability -> hire on Leta (`updateApplication`) -> send site POC & deliverables checklist. |
| **3. Ops / Quality & Billing** | Vetting, moderation, closeouts & cashflow | **1.** Clear `/staff/#moderation` review queue (approve self-serve client gigs).<br>**2.** Process `Leta Verified ($39)` requests in `/staff/#techs` (confirm phone, ID, COI, toolkit). | Collect completion photos/sign-offs from hired techs -> submit upstream partner deliverables -> invoice client & pay tech; reconcile Stripe (`Tech Pro`, `Verified`, `Business`, `Bid Desk`). |

---

## 4. Identity & Role Architecture for 3 Employees

- **Four distinct user types, one clean rule set (`packages/core/src/rbac.js` + `firestore.rules`):**
  1. **`field_tech`** (Web Tech Portal + iOS/Android Mobile Apps): finds 1099 work, calculates profit, applies, tracks applications.
  2. **`customer`** (Web Client Portal + iOS/Android Mobile Apps): posts gigs, imports WOs/CSV/JSON, shortlists/hires techs, gets hired phone/email contact.
  3. **`partner_dispatcher` / `remote_tech`** (Web-only portals): specialized partner tenant/remote views.
  4. **`staff`** (`founder`, `ops_manager`, `dispatcher`, `moderator`, `tech_success`, `support_lead`, `compliance`, `finance` — Web Console at `leta.repair/staff/` ONLY):
     - Provisioned **only** by founder invite (`staffInvite` callable or `scripts/staff/bootstrap-founder.mjs`) with Firebase Auth custom claims + `staff/{uid}.active === true`.
     - **Staff emails must remain separate** from any test `field_tech` or `customer` accounts (`staffInvite` refuses reusing an existing tech/client account so test sessions can never accidentally obtain moderator privileges).
     - On mobile (`mobile/`), if a staff email signs in, `UnsupportedRoleScreen` safely explains to use `leta.repair/staff/` and offers 1-tap **Sign out** to switch to a test account.

---

## 5. Monetization Priority Order for a 3-Person Team

1. **Managed Dispatch Spread (Highest Cashflow/Ticket — 20–30% Margin):** Clip or receive a work order for `$200–$600+`, advertise/assign at a fair 1099 payout (`$140–$450`), keep the `$50–$150+` margin per truck roll via phone/email follow-through.
2. **Client Self-Serve Subscriptions & Boosts (`Business \$79/mo`, `Job Boost \$29`):** Clients post direct WOs through web or mobile, reviewed cleanly in `/staff/#moderation`.
3. **Technician Subscriptions & Trust Badges (`Leta Verified \$39`, `Tech Pro \$12/mo`, `Bid Desk \$49/mo`):** Built organically by giving away adaptive search, Paste-a-Ticket profit math, and Launchpad for free.

---

## 6. Running & Scheduling the Daily Personalized Digest

```bash
# Preview matched technicians & top gigs without writing or emailing:
node services/aggregator/src/alerts/daily-digest.js --dry-run --json

# Live run (writes users/{uid}/notifications/digest-YYYY-MM-DD + sends via Resend):
RESEND_API_KEY=... FIREBASE_PROJECT_ID=... node services/aggregator/src/alerts/daily-digest.js --json
```

Run once daily (e.g. **7:30 AM local time** via Cloud Scheduler / GitHub Action / Ubuntu crontab alongside `openclaw`) so every signed-up technician wakes up to matched gigs before dispatch calls start.
