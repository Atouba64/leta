# Aggregation & compliance policy

How Leta collects opportunities, and why some platforms get a Launchpad instead of listings.
Source-by-source evidence: [`docs/research/sources-commercial.md`](../research/sources-commercial.md) and [`docs/research/sources-government.md`](../research/sources-government.md). Machine-readable stance per source: `access` in [`packages/core/src/registry.data.js`](../../packages/core/src/registry.data.js).

> Not legal advice. Have counsel review aggregator licences (Adzuna, Jooble, Careerjet) and any partnership requests before launch.

## The three integration modes

| Mode | When | What Leta does | Examples |
| --- | --- | --- | --- |
| `auto_ingest` | The source offers an **official API, feed or public job-board endpoint** whose terms allow reuse | The aggregator fetches on a schedule, normalizes to the Job schema, links back to the original, and shows the source name on every card | SAM.gov Opportunities API, Greenhouse/Lever/Ashby/SmartRecruiters/Workable public boards, USAJOBS, RSS feeds, licensed aggregator APIs |
| `deep_link` | Listings are public, but the terms forbid copying or automated collection | Leta builds a **search link** with the tech's filters (keywords, location) and opens the source in a new tab. Nothing is fetched or stored | Indeed, LinkedIn, Dice, ZipRecruiter, ClearanceJobs, RFPDB, BidNet Direct |
| `launchpad_only` | Listings are behind a login, or the terms ban scraping or aggregators | **Guided Launchpad**: step-by-step registration, requirements, fees, pay terms, approval time and a progress tracker. The tech brings tickets they already have to the **Paste-a-Ticket calculator** | Field Nation, WorkMarket, FieldEngineer, Cloudwork\|PRO, FieldTechnicians.com, Upwork, Angi, Thumbtack, prime supplier portals |

## What Leta will not do

- **No logging in on a user's behalf, no credential storage, no headless browsers or bots against login-walled platforms**, and no getting around rate limits, CAPTCHAs or IP blocks. Several of these platforms ban scraping and "aggregators" by name (WorkMarket, Cloudwork|PRO, FieldTechnicians.com, Indeed, LinkedIn, Upwork, Angi, Thumbtack). Doing it anyway would risk account bans for the techs, legal claims (breach of contract; computer-misuse laws), and the partnerships Leta needs for referrals and subcontracting.
- **No auto-applying** on third-party platforms. Indeed explicitly bans automated applications.
- **No republishing of confidential work-order details.** Pasted tickets are parsed **in the browser**; they're stored only if the tech saves them to their own private tracker (`users/{uid}/tracker`, owner-only rules).

This is the founder-requested "way around the login wall", done legally: the value moves from *copying* listings to *getting the tech onboarded and evaluating the offers they receive*.

## Requirements for every auto-ingested source

1. Official endpoint or documented feed; API keys stored server-side only (Secret Manager / `functions/.env`), never in the website.
2. Attribution: source name on every card and a link to the original posting (`externalUrl`); logos where a licence requires them (Adzuna: logo ≥ 116×23 px).
3. Respect rate limits and `minIntervalMinutes` per connector; identify the client honestly (generic User-Agent, no personal data).
4. Store only what's needed (title, summary, location, pay, dates, link). Full descriptions are stored only for Leta-hosted jobs.
5. Honour takedown requests within 2 business days (staff console → Compliance; `compliance.review` permission).
6. Re-verify terms every 6 months (`lastVerified` in the registry; the Sources module flags entries older than 180 days).

## URL import (clients)

Clients can import a job from a **public** URL. The aggregator fetches only that page, only when the client asks, with SSRF protection, and reads schema.org `JobPosting` data. Login-walled hosts (Field Nation, WorkMarket, …) are refused with `422 login_walled` before any request is made, and the UI asks the client to paste the text instead. The import creates a new Leta job owned by the client; the original link is kept for reference only.

Which hosts count as login-walled comes from each `launchpad_only` / `login_required` registry entry's **match hosts**, built by `scripts/registry/build-registry.mjs`. Match hosts must belong to the walled platform itself, so these are deliberately *not* matched (pages on them are public and can be imported):

- an organisation's main website when the entry's homepage is just an informational page there (defense primes, university and government procurement offices: e.g. `lockheedmartin.com`, `leidos.com`, `sbsd.virginia.gov`) — their supplier portals are matched through the entry's signup/search URLs or explicit overrides instead;
- shared multi-tenant hosts (Jaggaer/SciQuest, Podio, Workday, NEOGOV, iCIMS, Google Forms…) and bare `.edu` / `.gov` / `.mil` parent domains. Matching one tenant on a shared host (e.g. a `?CustOrg=` portal) would need a dedicated rule.

Known gap: the login-wall check runs on the URL the client submits; a redirect hop that lands on a walled host is not re-checked yet (the SSRF checks do run on every hop).

## Government sources

Federal: SAM.gov Opportunities API (public key), USAJOBS, SBA SubNet (deep link). State/local portals (eVA, eMMA, DC, Georgia) are integrated only through official public feeds/exports; otherwise deep links + a registration Launchpad. Prime-contractor supplier portals are always `launchpad_only`.
