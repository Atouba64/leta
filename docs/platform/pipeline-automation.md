# Automated & Manual 1099 Opportunity Pipeline

> **Target corridor:** Georgia (`GA`), South Carolina (`SC`), North Carolina (`NC`), and the DMV (`VA`, `MD`, `DC`) + nationwide remote 1099 field-IT roles.
> **Cadence:** Manual on-demand **and** twice daily automatically — **05:30** early morning and **16:00** (4:00 PM) evening **local wall-clock time, regardless of timezone**.
> **Compliance:** Strictly follows [`aggregation-policy.md`](./aggregation-policy.md). Never scrapes behind login walls, CAPTCHAs, or WAFs; uses only official APIs, CC-BY/SODA public datasets, syndication feeds, and pre-filled Deep-Link / Chrome Clipper radars.

---

## 1. Quick Start (Manual Run)

```bash
# 1. Fast safe dry-run (checks public ATS + DC OCP + Montgomery County MD without writing DB or pulling 241 MB SAM CSV)
npm run ops:1099:fast

# 2. Full public scan dry-run (includes SAM.gov nightly extract filtered to GA,SC,NC,VA,MD,DC)
npm run ops:1099:dry

# 3. Live run (writes new/changed/closed jobs to Firestore, triggers saved-search alerts,
#    sends morning tech digest in morning runs, and writes briefing reports)
npm run ops:1099
```

Or invoke the portable shell wrapper directly from any directory:

```bash
./scripts/ops/run-1099.sh --dry-run
```

> [!NOTE]
> If GCP / Firestore credentials (`GOOGLE_OAUTH_ACCESS_TOKEN`, Cloud Run / ACA identity, or `FIRESTORE_EMULATOR_HOST`) are not set when running locally, `bootstrap-1099.mjs` automatically enters **safe dry-run preview fallback** and still writes full reports under `.leta/reports/latest.md` and `.leta/reports/latest.json` (use `--strict-store` in production to fail loudly instead).

---

## 2. Automatic Twice-Daily Scheduling (Timezone-Agnostic)

### Option A — macOS (`launchd`) or Linux (`crontab`) Local Scheduler

Install OS-native local wall-clock triggers at **5:30 AM** and **4:00 PM**:

```bash
# Install LaunchAgent (macOS) or user crontab block (Linux)
npm run ops:schedule:install

# Inspect status / installed schedule
npm run ops:schedule:status

# Preview plist/crontab changes without applying
node scripts/ops/install-twice-daily-schedule.mjs --install --dry-run

# Remove schedule cleanly
npm run ops:schedule:uninstall
```

Because both `StartCalendarInterval` (macOS `launchd`) and standard `crontab` evaluate **host local wall-clock time**, the pipeline runs at 5:30 AM and 4:00 PM automatically even when changing laptops or timezones. Logs are saved in `.leta/logs/`.

### Option B — Cloud / GitHub Actions ([`.github/workflows/1099-pipeline.yml`](../../.github/workflows/1099-pipeline.yml))

GitHub Actions `cron` triggers only in UTC, so `.github/workflows/1099-pipeline.yml` runs hourly (`0 * * * *`) with `--scheduled`. Inside [`bootstrap-1099.mjs`](../../scripts/ops/bootstrap-1099.mjs), `Intl.DateTimeFormat` checks the current hour in `LETA_PIPELINE_TZ` (default `America/New_York`, configurable in repo **Settings → Variables**):

- Runs the full pipeline ONLY during hour **`5`** (5:00–5:59 AM local) and hour **`16`** (4:00–4:59 PM local) — completely immune to Daylight Saving Time transitions and portable across any IANA timezone.
- Can also be run manually anytime via GitHub Actions **Run workflow** (`workflow_dispatch`) with `states`, `timezone`, and `dry_run` inputs.

---

## 3. What Each Pass Executes

1. **Sanctioned Multi-Source Ingest (`runIngest`)**
   - **SAM.gov (`sam-gov`):** Official public nightly CSV (zero API key) + intra-day keyed API when `SAM_API_KEY` is configured, locally filtered to `GA,SC,NC,VA,MD,DC` across field IT / cabling / security NAICS & PSC codes.
   - **Open Data DC OCP (`dc-ocp`):** Zero-key ArcGIS REST API deduplicated by `SOLICITATIONNUMBER` with NIGP aggregation.
   - **Montgomery County MD (`montgomery-county-md-solicitations`):** Zero-key Socrata SODA API with Eastern-time date anchoring & Local Small Business Reserve tags.
   - **Public Employer ATS Boards (`ats-greenhouse`, `ats-lever`, `ats-ashby`, `ats-smartrecruiters`):** Zero-key APIs seeded with curated verified boards (`connectwise,ninjaone,simplisafe`, `crusoe,lambda`, `Vivint,BoschGroup`) plus any `*_BOARDS` / `*_COMPANIES` env or Firestore overrides.
   - **Adzuna (`adzuna`) & Syndicated RSS (`rss-feeds`):** Defaults pre-configured for `Georgia`, `South Carolina`, `North Carolina`, `Virginia`, `Maryland`, and `District of Columbia` whenever `ADZUNA_APP_ID`/`ADZUNA_APP_KEY` or `RSS_FEEDS` are present.
2. **Lifecycle Cleanup, Alerts & Morning Personalized Tech Emails**
   - Closes disappeared snapshot listings and expired bids via `ingest_state` diffing.
   - Fires matching saved-search alerts (`alerts.js`).
   - During **morning** live passes (`slot === 'morning'`), sends personalized matching 1099 digests (`daily-digest.js`) telling signed-up techs how to apply on `leta.repair` / mobile app, reply to `support@leta.repair`, call/text `(470) 252-6681`, or message Leta's bot.
3. **Executive Briefing & State-by-State Chrome Clipper Radar**
   - Generates `.leta/reports/latest.md`, `.leta/reports/latest.json`, and 30-day rolling archives.
   - Outputs pre-filled search URLs across Georgia GPR, South Carolina SCBO, North Carolina eVP, Virginia eVA, Maryland eMMA, SBA SubNet, Dice, Indeed, ClearanceJobs, LinkedIn, and ZipRecruiter for 1-click Chrome Clipper / staff triage, plus optional Resend summary email to `STAFF_BRIEFING_EMAILS`.
