# Commercial work sources for Leta techs: classification and onboarding research

- **Last verified:** 2026-12-04
- **Companion data file:** `packages/core/data/sources.commercial.json`
- **Rule applied:** a source is `auto_ingest` only if it offers an official API, feed or public job-board endpoint whose terms allow it.
  - If the public search pages can be linked, the source is `deep_link`.
  - Login-walled sources get a Guided Launchpad (`launchpad_only`).
- **Unverified items:** anything we couldn't confirm against an official page is marked "(unverified)".

> Not legal advice. Several of these conclusions rest on ToS readings. Have counsel review the four aggregator contracts (Adzuna licence, Jooble written permission, Careerjet publisher terms, Dice/ZipRecruiter permission requests) before launch.

---

## 1. Summary table

| Source | Category | Listings visibility | Official API | ToS on automated access | Recommended mode |
|---|---|---|---|---|---|
| Field Nation | b2b_marketplace | login_required | employer_only (buyer REST v2) | restricted | **launchpad_only** |
| WorkMarket (ADP) | b2b_marketplace | login_required | employer_only | **prohibited** (names scrapers/aggregators) | **launchpad_only** |
| FieldEngineer.com | b2b_marketplace | login_required | none | unclear | **launchpad_only** |
| Cloudwork\|PRO | b2b_marketplace | login_required | none | **prohibited** (Sec. 12a) | **launchpad_only** |
| TechLink Services | b2b_marketplace | login_required | none | unclear (no ToS published) | **launchpad_only** |
| Kinettix | b2b_marketplace (really a dispatcher/MSP) | login_required | employer_only (Dispatch1) | restricted | **launchpad_only** (and a client/prime target) |
| Techmate | b2b_marketplace | login_required | none | unclear | **launchpad_only** |
| Barrister Global Services | b2b_marketplace | mixed (postings syndicated to job boards) | none | unclear | **launchpad_only** |
| FieldTechnicians.com *(added)* | b2b_marketplace | login_required | none | **prohibited** (Sec. 32) | **launchpad_only** |
| ServiceChannel *(added)* | b2b_marketplace (business-only) | login_required | partner_only | unclear | **launchpad_only** (Leta-the-business) |
| Dice | staffing_board | public | public_open (official MCP server, no auth) | restricted (T&C 8.2: prior written authorization) | **deep_link** |
| ClearanceJobs | staffing_board | mixed | none | **prohibited** | **deep_link** |
| Indeed | staffing_board | public | employer_only (Job Sync/Sponsored Jobs; MCP is Claude-only and needs a login) | **prohibited** (Sec. 21) | **deep_link** |
| ZipRecruiter | staffing_board | public | public_open (official MCP `search_jobs`, no auth); partner Jobs API posts only | restricted | **deep_link** |
| LinkedIn | staffing_board | mixed (guest search) | partner_only (Job Posting API, closed to new partners) | **prohibited** (Sec. 8.2) | **deep_link** |
| RFPDB | rfp_aggregator | mixed | none (RSS/Atom feeds exist) | restricted (crawling banned; no republish licence) | **deep_link** |
| Bidnet Direct | rfp_aggregator | mixed | none | unclear | **deep_link** + vendor guide |
| Public Bid Tracker | rfp_aggregator | public | none | unclear (no ToS) | **deep_link** |
| SAM.gov Opportunities API *(added)* | rfp_aggregator | public | public_keyed | permitted_via_api | **auto_ingest** |
| Upwork | freelance_marketplace | mixed | partner_only (GraphQL; commercial use needs written permission) | **prohibited** | **launchpad_only** |
| Angi | home_services | login_required | none | **prohibited** (also names "deep-link") | **launchpad_only** |
| Thumbtack | home_services | login_required | partner_only (pro CRM integrations) | **prohibited** | **launchpad_only** |
| Adzuna API | job_aggregator_api | public | public_keyed | restricted (14-day trial, then commercial licence) | **auto_ingest** (after licence) |
| Jooble API | job_aggregator_api | public | public_keyed | permitted_via_api (get it in writing) | **auto_ingest** |
| Careerjet API v4 | job_aggregator_api | public | partner_only (publisher key) | restricted (no job DB, static IP) | **auto_ingest** (live pass-through only) |
| USAJOBS API | job_aggregator_api | public | public_keyed | permitted_via_api | **auto_ingest** (W-2 lane) |
| Greenhouse Job Board API | ats_public_board | public | public_open | permitted_via_api | **auto_ingest** |
| Lever Postings API | ats_public_board | public | public_open | permitted_via_api | **auto_ingest** |
| Ashby Posting API | ats_public_board | public | public_open | permitted_via_api | **auto_ingest** |
| SmartRecruiters Posting API | ats_public_board | public | public_open | permitted_via_api | **auto_ingest** |
| Workable public endpoint | ats_public_board | public | public_open | permitted_via_api | **auto_ingest** |

### Economic constants (2026)

| Constant | Value | Source |
|---|---|---|
| IRS standard business mileage rate | **72.5 cents/mile** (up 2.5 cents) | IR-2025-128, Dec. 29, 2025: https://www.irs.gov/newsroom/irs-sets-2026-business-standard-mileage-rate-at-725-cents-per-mile-up-25-cents |
| Self-employment tax rate | **15.3%** (12.4% SS + 2.9% Medicare) | https://www.irs.gov/businesses/small-businesses-self-employed/self-employment-tax-social-security-and-medicare-taxes |
| Social Security wage base | **$184,500** | Same IRS page; SSA 2026 fact sheet https://www.ssa.gov/news/en/cola/factsheets/2026.html |

Notes on the constants:
- Medicare has no cap. Above $200k single / $250k joint, an extra 0.9% Additional Medicare Tax applies.
- SE tax is computed on 92.35% of net SE earnings (standard Schedule SE method; not re-quoted from a fetched IRS page).

---

## 2. Per-source notes

### B2B on-demand field service marketplaces

None of these platforms has a public listing feed or an API for technicians. Where an API exists, it's for buyers. All of them are `launchpad_only`.

#### Field Nation
- **Fees:** 10% of work order value (Provider Terms Sec. 5.1a say "up to 10%").
  - Without your own GL COI, an extra insurance charge applies: about 1.5% on current pages; a 2018 article said 1.95%.
  - Field Nation Pro is 13.9% total (10% + 3.9% SaaS). It adds On-Demand Pay, SmartMatch and one free screening a year.
  - https://fieldnation.com/insights/technician-fees, https://fieldnation.com/?p=18052
- **Insurance asked for:** $1M CGL, $1M auto and workers' comp where required (https://app.fieldnation.com/legal/?a=provider).
- **Screenings:** background check and drug test through the Checkr integration. They're optional, but schools, banks and government buyers require them (https://fieldnation.com/insights/background-check-drug-tests).
- **Onboarding:**
  - Free signup (https://fieldnation.com/providers/signup), then W-9, then mandatory platform training, then COI, then payout setup.
  - Service-company accounts need an EIN.
  - Business entity validation applies in CA, MA, NJ and NY after 50+ work orders in 12 months.
- **Pay:** buyer-set net terms that start at approval. Weekly Friday payouts by direct deposit or PayPal. Field Nation says 45% of work orders are approved within 1 day and 90% within 9 days.
- **ToS:** the User Agreement (Jan 2025) doesn't name scraping. It does bar compiling lists of users and disclosing work order terms (https://app.fieldnation.com/legal/?a=user).
- **API:** the buyer REST API is at https://developer.fieldnation.com/docs/rest-api/introduction/ (OAuth). It manages work orders and is not a jobs feed.

#### WorkMarket (ADP)
- **Fees:** workers pay no platform fee; clients pay it. FastFunds early pay costs 2.5% and pays in about 1 business day (https://workmarket.adp.com/tos).
- **ToS:** explicitly bans access "by scripts, scraping tools, or automated services", and data scrapers or aggregators. **Prohibited.**
- **Onboarding:**
  - Join at https://workmarket.adp.com/contractors/join-workmarket.
  - Build an IT Field Services profile (https://workmarket.adp.com/contractors/itfs-marketplace).
  - Submit an e-W-9; the tax ID is verified before a bank account can be added.
  - Accept client "Labor Cloud" invites and meet each client's background check, drug test and agreement requirements. Vendor and cost are set per client; the help center returned 403 to us.
- **OnForce:** this legacy marketplace was acquired by WorkMarket in Aug 2017, so it isn't a separate source (https://www.globenewswire.com/news-release/2017/08/10/1083209/0/en/workmarket-acquires-onforce.html).

#### FieldEngineer.com
- **Fees:** 10% of all payments, including expenses and allowances, plus 1.5% if you have no GL policy of your own (https://www.fieldengineer.com/help/how-is-the-pay-calculated-what-are-the-deductible-charges).
- **Pay:**
  - Paid after customer acceptance; funds release automatically if the customer doesn't act within 5 days.
  - Transfers run Tuesday and Friday and take 2-3 business days, to a checking account (not savings), PayPal or Payoneer (https://fieldengineer.com/legal/payment-of-providers).
- **Background check:** criminal history plus MVR when the customer requires it. Vendor and cost unpublished (unverified).
- **Signup:** https://fieldengineer.com/engineer-signup
- **ToS:** we found no scraping clause in the pages we could read, so the stance is "unclear". Listings are visible only to registered engineers.

#### Cloudwork|PRO (Bend, OR)
- **Requirements:**
  - $1M per occurrence CGL (professional liability doesn't count).
  - W-9.
  - Recruiter interview.
  - Background check through Backgrounds Online; only felonies disqualify (https://cloudworkpro.com/background-check-policy/).
- **Approval time:** usually within 2 days, sometimes the same day (https://cloudworkpro.com/independent-technicians/technician-faqs/).
- **Pay:** 14 days plus client terms after approval, through Hyperwallet. ExpressPay pays in 7 days for 3.9%.
- **Surprise on fees:** the FAQ and the 2022 press release say technicians pay no fee. But the ToS updated 06-21-26 (Sec. 7.3-7.4) adds a technician platform fee from an unpublished Fee Schedule (https://cloudworkpro.com/terms-of-use/). Confirm the rate before recommending it.
- **ToS:** Sec. 12(a) bans scraping and data-mining. **Prohibited.**

#### TechLink Services
- **Which "Techlink":** techlinkservices.com, a rollout and install firm also based in Bend, OR. It may be related to Cloudwork|PRO (unverified).
- **How to join:**
  - Apply at https://techlinkservices.com/apply-for-work-orders/.
  - Portal: https://portal.techlinksvc.net/signup. Work runs through the MOBI app.
  - Open to the US, Canada and Puerto Rico.
- **Fees:** no mandatory fees. Optional 1.5% insurance fee and optional 6% ExpressPay (https://techlinkservices.com/technicians/).
- **Not published:** a ToS, insurance minimums or a background-check vendor (unverified).

#### Kinettix
- **What it is:** a dispatch provider and MSP (Dispatch1 platform, "25K+ vetted techs"), not an open marketplace. No 1099 sign-up found (https://www.kinettix.com/).
- **How techs reach its work:** Kinettix helps clients run talent pools on Field Nation (https://fieldnation.com/insights/kinettix-interview), so techs most likely get Kinettix work through Field Nation or WorkMarket (unverified).
- **For Leta:** pitch Leta (the company) to Kinettix as a Virginia regional subcontractor.
- **ToS:** website terms allow personal, non-commercial use only (https://www.kinettix.com/terms-of-use-2023).

#### Techmate
- **Which "Techmate":** Techmate Technologies (techmate.com), YC-backed, offering on-demand onsite IT and smart hands.
- **Network:** 7,000+ techs in 450+ cities. Accepts the "top 5%" through a 4-step vetting process. Markets steady local hours to techs (https://techmate.com/become-a-technician/).
- **Not published:** an application form (you apply through the contact page), fees, pay terms or a ToS.

#### Barrister Global Services Network
- **How to join:** no technician portal. Use the contact form option "Technician Work Opportunities / Recruitment" (https://barrister.com/contact/), or apply to job-board postings.
- **Rates:** a May 2026 1099 posting quoted about $35 flat for break/fix, projects from about $25/hr, ACH Net 7 or Net 30, and 1+ year of experience (https://www.career.com/job/barrister-global-services-network-inc/field-service-technician-independent-contractor/j202605061203113092922).
- **Aggregator note:** its postings are syndicated to job boards, so they can reach Leta legitimately through Adzuna, Jooble or Careerjet.

#### FieldTechnicians.com *(added)*
- **Fees:** the lowest found. 7.5% of labor and travel with a qualifying COI, 8.75% without one. No membership fee, and expenses aren't charged (https://fieldtechnicians.com/terms, v2026-11-17).
- **Pay:** at least weekly through Stripe Connect, even before the buyer pays.
- **COI:** must name FieldTechnicians.com, LLC as additional insured, with GL $1M/$2M, auto $1M CSL, and WC plus $1M EL.
- **ToS:** Sec. 32 bans scraping. **Prohibited.**
- **Signup:** https://fieldtechnicians.com/fsp/signup

#### ServiceChannel *(added; business-only)*
- **Fees:** usage fee of 1.5% per invoice, capped at $4 (since June 14, 2024). Work won through Scout, Search or Managed programs carries a 5% commission (https://servicechannel.atlassian.net/wiki/spaces/SCUCP/pages/586088951/ServiceChannel+Usage+Fees).
- **For Leta:** this is company-level registration (https://servicechannel.com/services-providers/get-started/), suited to Leta-the-business winning multi-site retail and facilities low-voltage work.
- **Unverified:** insurance minimums.

### Staffing / C2C / freelance boards

#### Dice
- **ToS:** T&C updated 12/03/2025 (https://www.dice.com/about/terms-and-conditions). Without prior written authorization:
  - Sec. 8.2(j) and (aa) ban robots, spiders and retrieval apps used to "retrieve, index, data mine, or in any way reproduce".
  - Sec. 2.1 bans republishing, and Sec. 8.2(h) bans reselling.
- **Surprise:** Dice runs an official job-search MCP server at `https://mcp.dice.com/mcp`, with no auth (https://www.dice.com/about/mcp).
  - Its `search_jobs` tool takes `keyword`, `location`, `radius`, `employment_types` (FULLTIME, CONTRACTS, PARTTIME, THIRD_PARTY), `workplace_types`, `posted_date`, `jobs_per_page` (≤100) and `page_number`.
  - It's aimed at personal AI clients, and no usage terms grant third-party ingestion. **Ask Dice (DHI Group) for written permission before any automated use.**
- **Deep link:** `https://www.dice.com/jobs?q={q}&location={location}` loaded with HTTP 200. Parameter names come from third-party docs. A web contract filter (`filters.employmentType=CONTRACTS`) is unverified.
- **Signup:** free at https://www.dice.com/register.

#### ClearanceJobs
- **Operator:** DHI Group, the same parent as Dice.
- **ToS:** updated Dec 3, 2025 (https://about.clearancejobs.com/terms-of-service). Bans unapproved devices, robots and spiders (Sec. 8.2(j), (aa)), republishing (Sec. 2.1) and AI training (Sec. 8.2(k)). **Prohibited.**
- **Clearance:** employers may post only jobs that require a clearance (Sec. 8.2(c)), so the board is only useful to techs who hold one.
- **Deep link:** `https://www.clearancejobs.com/jobs?keywords={q}&location={location}` loaded with 200, but we couldn't confirm the parameters filter results (unverified).

#### Indeed
- **ToS:** https://www.indeed.com/legal, Sec. 21 Site Rules:
  - No bots, scrapers, spiders, "AI or Agentic AI" used to access or data-mine the site.
  - No crawling, scraping or reproducing content, except crawling as robots.txt allows.
  - Job seeker use is limited to personal, non-commercial purposes.
  - Automating Indeed Apply is prohibited.
  - The Affiliate AUP bars redistributing or storing job search results.
- **APIs:** current APIs (Job Sync, Sponsored Jobs, Employer Data, Hiring Lab) are for ATSs, employers and market data (https://docs.indeed.com/support/faq).
  - The legacy Publisher job-search API was retired around 2023-2024 (per a third party; date unverified).
  - The official Indeed MCP (https://docs.indeed.com/mcp) is Claude-connector-only and needs an Indeed sign-in.
- **Deep link:** `https://www.indeed.com/jobs?q={q}&l={location}` (unverified; Indeed returns 403 to automated checks). `jt=contract` is a commonly documented filter (unverified).
- **Mode:** **deep_link only, no auto-apply.**

#### ZipRecruiter
- **ToS:** https://www.ziprecruiter.com/terms bans crawling and scraping by bots, scrapers or spiders, and AI training. This comes from a third-party copy (https://conductatlas.com/platform/ziprecruiter/ziprecruiter-terms-of-use/ai-and-web-scraping-prohibition/); the official page returned 403 to our checks.
- **Surprise:** ZipRecruiter's official `llms.txt` (https://www.ziprecruiter.com/llms.txt) advertises a "ZipRecruiter Job Search MCP".
  - Endpoint `https://api.ziprecruiter.com/mcp`, docs at https://api.ziprecruiter.com/mcp/docs.
  - `search_jobs` searches by keywords, location, salary, employment type and recency; it's "Read only, no auth required".
  - It's meant for AI agents. We found no grant to republish results on a third-party board.
- **Partner API:** the Partner Platform Jobs API (`https://api.ziprecruiter.com/partner/v0/job`, Basic auth) only creates and closes job listings (https://www.ziprecruiter.com/partner/documentation/job-api/).
- **Deep links:** `llms.txt` documents path pages `https://www.ziprecruiter.com/Jobs/[Job-Title]/-in-[City],[ST]`. It warns not to build them from user input, because slugs it doesn't cover return 404. Use the job search home (https://www.ziprecruiter.com/Search-Jobs-Near-Me) or a curated set of title slugs.

#### LinkedIn
- **ToS:** User Agreement Sec. 8.2 (effective Nov 3, 2025; https://www.linkedin.com/legal/user-agreement) bans scraping software, bots and copying content. The help center bans crawlers and extensions (https://www.linkedin.com/help/linkedin/answer/a1341387).
- **API:** the Job Posting API only posts jobs. LinkedIn says "We are currently not accepting new partnerships" (https://learn.microsoft.com/en-us/linkedin/talent/job-postings/api/overview?view=li-lts-2026-04).
- **Deep link:** guest search `https://www.linkedin.com/jobs/search?keywords={q}&location={location}` loaded with 200. The contract filter `f_JT=C` comes from third parties (unverified).

#### Upwork
- **ToS:**
  - The Terms ban robots, spiders and scrapers without written permission.
  - The API & MCP Terms ban scraping and enumeration.
  - The help center says even API-key holders can't scrape (https://support.upwork.com/hc/en-us/articles/43342677368467-Use-bots-and-other-automation-properly).
  - Commercial API use is "only to select commercial partners with prior written permission" (https://support.upwork.com/hc/en-us/articles/17995890765459--Commercial-API-use).
  - **Prohibited.**
- **RSS:** discontinued after Aug 20, 2024 (https://support.upwork.com/hc/en-us/articles/52052528243731-RSS-deprecation).
- **Fees:**
  - Variable freelancer service fee of 0-15% per contract, fixed at contract start (https://www.upwork.com/pricing/freelancer).
  - Connects cost $0.15 each; Basic includes 10 a month (https://www.upwork.com/resources/is-upwork-free).
  - Freelancer Plus is $19.99/mo (third-party; unverified).
- **Onboarding:**
  - Sign up at https://www.upwork.com/nx/signup/ and complete a profile, which must be approved.
  - Verify ID (government ID plus video call or photo, within 7 days when prompted; review takes up to 48h).
  - Add a W-9 and a payout method.
- **Fit:** low for onsite field work.

### RFP / bid sources (for Leta-the-business)

#### RFPDB (The RFP Database, rfpdb.com; acquired by MyGovWatch in 2022)
- **ToS:** the User Agreement (https://www.rfpdb.com/view/agreement) "strictly" prohibits scraping and "creating a program to crawl through The Database service and extract its data" unless MyGovWatch authorizes it. A "Lead" is only buyer, title and due date.
- **Feeds:** per-category RSS and Atom feeds exist. IT RSS: `https://www.rfpdb.com/view/feed/identifier/c14192df9fad.rss`. It returned **0 items** on 2026-12-04, and `/view/all` showed only about 6 RFPs.
- **Pricing:** credit-based, not published (unverified).
- **Recommendation:** deep-link only, low priority.

#### Bidnet Direct (SOVRA)
- **Plans:**
  - Free Basic registration covers member-agency bids and real-time matches (https://www.bidnetdirect.com/public/user-registration).
  - SOVRA supplier pricing lists Local (1 state) $100/mo, Regional (3 states) $200/mo and National $330/mo (https://www.sovra.com/pricing-suppliers/).
  - A third party captured annual prices of $599, $1,199 and $1,999 on Aug 26, 2026 (https://civiciq.com/blog/civic-iq-bidnet-direct-pricing; unverified).
- **ToS:** https://www.bidnetdirect.com/terms-conditions has "Limited copyright license" and "Member obligations" sections, but the clause text wasn't machine-readable to us (unverified). **Treat automated use as not permitted.**
- **Registration guide:** https://www.sovra.com/wp-content/uploads/2025/04/Guide-to-Register-on-Bidnetdirect.com_.pdf

#### Public Bid Tracker (publicbidtracker.com)
- **What it is:** a free, independent site, "not a government site", with no account required. It republishes open bids from **9 state portals (OR, WA, CA, FL, TX, GA, VA, PA, AZ)** plus USAspending.gov federal awards, updated daily (https://publicbidtracker.com/about).
- **Virginia coverage:** sourced from eVA (https://mvendor.cgieva.com/Vendor/public/AllOpportunities.jsp). The VA IT page (https://publicbidtracker.com/virginia/information-technology/) listed 40 open bids on 2026-12-04, but the "IT" category is loose.
- **Not available:** a ToS, an API or RSS.
- **Recommendation:** deep-link only. Build any connector from the **primary** sources (SAM.gov API below; eVA).

#### SAM.gov Get Opportunities Public API *(added)*
- **Endpoint:** `GET https://api.sam.gov/opportunities/v2/search` (https://open.gsa.gov/api/get-opportunities-public-api/).
- **Auth:** a free personal API key from SAM.gov Account Details.
- **Rate limits:** GSA docs for sibling SAM APIs list 10 requests/day for a non-federal key with no role, and 1,000/day with a role or a system account (https://open.gsa.gov/api/exclusions-api). We assume the same applies here (unverified).
- **Redistribution:** the docs don't address it; federal notices are public government information (treat as permitted, unverified).

### Home services

#### Angi
- **Signup:** free at https://signup.angi.com/pro (service, ZIP, name, business name, mobile).
- **Angi Pro Agreement (v1.5, effective Oct 6, 2026, at https://www.angi.com/terms):**
  - Owner, principal or manager background check: an FCRA consumer report using SSN and DOB.
  - Keep required licenses, and be bonded and insured "at levels required by applicable law or applicable industry standard".
  - Leads are paid "as part of a subscription, per Lead, or as part of a bundle of Leads". An annual membership fee and early-termination fee may apply per contract.
  - Payments collected through Angi carry a **3% convenience fee**.
- **Lead prices:** per-lead prices vary; third-party estimates run $15-$85 (unverified).
- **ToS:** Terms of Use effective Aug 13, 2026. **Surprise:** they bar any "deep-link, page-scrape, spider, robot, crawl…" used to access, copy, search or monitor the site. Link only to the homepage or the pro signup page.

#### Thumbtack
- **ToS:** Terms updated July 10, 2026 (https://www.thumbtack.com/terms):
  - "Unauthorized Scraping: Using automated tools (including robots, spiders, or scrapers, etc.) to access the Platform without Thumbtack's prior written consent."
  - Copying content "for use on a mirrored, competitive, or third-party site" is also banned.
- **API:** the Thumbtack API (API Terms updated Apr 22, 2026, https://developers.thumbtack.com/content/termsofuse) covers pro integrations: leads, messages and reviews flowing to CRMs.
- **Onboarding:**
  - Sign up at https://www.thumbtack.com/pro.
  - Account owners must pass a **free** criminal background check, re-run annually; no SSN needed (https://help.thumbtack.com/article/background-checks, from search summary; the page renders by JS).
- **Lead pricing:** the pro sets a per-lead price per service (subject to minimums) and a weekly budget (https://help.thumbtack.com/article/set-lead-prices). Community-reported leads cost $16-$80+ (anecdotal).

### Aggregator APIs and ATS boards (the legitimate auto-ingest pool)

#### Adzuna API
- **Search parameters** (official spec, https://developer.adzuna.com/swagger/spec/test2.json):
  - Keywords: `what`, `what_or`, `what_exclude`, `title_only`.
  - Location: `where`, `distance` (km).
  - Recency and category: `max_days_old`, `category`.
  - Job type: `full_time`, `part_time`, `contract`, `permanent`.
  - Other: `salary_min`, `salary_max`, `sort_by`, `results_per_page`.
- **Job fields:** `redirect_url`, `contract_type`, `contract_time`, `salary_*`, and `description` cut to 500 characters.
- **Terms** (https://developer.adzuna.com/docs/terms_of_service):
  - Commercial use is allowed only for a **14-day trial**; after that, a **licence agreement** is required.
  - Every listing needs an "Adzuna" label of at least 116x23 px, linked to Adzuna.
- **Rate limits:** shown in your account. The commonly cited 25/min and 250/day are unverified.
- **US category slug:** `it-jobs` is unverified; confirm it with `/jobs/us/categories`.

#### Jooble API
- **Endpoint:** `POST https://jooble.org/api/{key}` with a JSON body.
  - `keywords` and `location` are required.
  - Optional: `radius` (km: 0/4/8/16/26/40/80), `page`, `ResultOnPage`, `salary`.
- **Response:** `totalCount` and `jobs[]{title, location, snippet, salary, source, type, link, company, updated, id}`.
- **Quota:** free tier of 100 requests/day per key, with a separate key per country.
- **Terms:** no API terms are published. The consumer Terms (https://jooble.org/info/terms) ban republishing without written permission, so **get permission in the key-approval email.**

#### Careerjet API v4
- **Endpoint:** `GET https://search.api.careerjet.net/v4/query`, Basic auth with the key as username and an empty password.
- **Parameters:**
  - `locale_code` (en_US; unverified), `keywords`, `location`.
  - `contract_type` (p/c/t/i/v), `work_hours` (f/p), `sort`.
  - `page` (1-10), `page_size` (≤100), `radius`.
  - `user_ip` and `user_agent` are **required**.
- **Terms:**
  - No "independent job database, search index, or competing job search service".
  - Declared **fixed IPs**; "serverless environments… are not supported" (https://www.careerjet.com/partners/api/terms-and-conditions).
  - Paid through a revenue share.

#### USAJOBS API
- **Endpoint:** `GET https://data.usajobs.gov/api/search` with headers `Host`, `User-Agent` (your registered email) and `Authorization-Key`.
- **Parameters:** `Keyword`, `LocationName`, `Radius`, `JobCategoryCode`, `PositionScheduleTypeCode`, `DatePosted`, `ResultsPerPage` (≤500), `Page`.
- **Terms:** the data may be redistributed commercially without OPM approval (https://developer.usajobs.gov/guides/terms-of-use).
- **Relevance:** these are W-2 federal jobs.

#### Greenhouse, Lever, Ashby, SmartRecruiters and Workable
These are all official, no-key, read-only public endpoints.

- **Greenhouse:** `GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true`, with no server-side search. Confirmed tokens: spacex, coreweave, simplisafe, connectwise, ninjaone (https://developers.greenhouse.io/job-board.html).
- **Lever:** `GET https://api.lever.co/v0/postings/{site}?mode=json&commitment=&location=&skip=&limit=`. The docs note published postings "may be scraped by third parties". Confirmed: zoox (https://github.com/lever/postings-api).
- **Ashby:** `GET https://api.ashbyhq.com/posting-api/job-board/{name}?includeCompensation=true`. Fields include `employmentType` (FullTime/PartTime/Intern/**Contract**/Temporary), `workplaceType` and `isListed`. Confirmed: crusoe, Lambda (https://developers.ashbyhq.com/docs/public-job-posting-api).
- **SmartRecruiters:** `GET https://api.smartrecruiters.com/v1/companies/{id}/postings?q=&country=us&destination=PUBLIC&locationType=ONSITE&limit=100&offset=&releasedAfter=`. Limit 10 requests/sec. Confirmed: BoschGroup, Securitas, Vivint, Sodexo (https://developers.smartrecruiters.com/docs/posting-api).
- **Workable:** `GET https://www.workable.com/api/accounts/{subdomain}?details=true`, which 302-redirects to `apply.workable.com/api/v1/widget/accounts/{subdomain}` (https://help.workable.com/hc/en-us/articles/115012771647). No field-tech employer confirmed yet.

Caveats:
- None of the five vendors publishes terms that specifically cover aggregators.
- Most of these roles are W-2.
- Always link out to the employer's posting and never take applications on the employer's behalf.

---

## 3. Recommended auto-ingest connectors (ranked)

Ranked for contract IT field work. Every connector should store `sourceId`, the external id, `fetchedAt` and the original URL; always link out (`applyFlow: external_only`); and expire records that aren't seen on the next poll.

### 1. Adzuna: best breadth for "Indeed-style" contract gigs (needs a commercial licence)

```
GET https://api.adzuna.com/v1/api/jobs/us/search/{page}
  ?app_id={APP_ID}&app_key={APP_KEY}
  &what_or=technician deskside cabling POS "smart hands" "low voltage"
  &where={City, ST}&distance=80
  &contract=1&max_days_old=14&sort_by=date&results_per_page=50
  [&category=it-jobs   # verify slug via /v1/api/jobs/us/categories]
```

- **Auth:** `app_id` and `app_key` as query parameters; free signup.
- **Licence:** sign the commercial licence before going past the 14-day trial.
- **Attribution:** "Adzuna" label of at least 116x23 px, linked to Adzuna. Send users through `redirect_url`.
- **Store:** `id`, `title`, `company.display_name`, `location.display_name`, `created`, `contract_type`, `contract_time`, `salary_min/max`, `redirect_url`.

### 2. Curated ATS boards: no key, cleanest terms, direct employers
Seed a `boards` collection of MSPs, ISPs, data-center operators, POS vendors and security integrators. Poll daily with a concurrency cap and filter on your side for field roles.

```
Ashby:            GET https://api.ashbyhq.com/posting-api/job-board/{name}?includeCompensation=true
                  filter employmentType in (Contract, Temporary) && workplaceType == OnSite && isListed
SmartRecruiters:  GET https://api.smartrecruiters.com/v1/companies/{id}/postings
                  ?q=technician&country=us&destination=PUBLIC&locationType=ONSITE&limit=100&offset={n}&releasedAfter={iso}
Greenhouse:       GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true
Lever:            GET https://api.lever.co/v0/postings/{site}?mode=json&commitment=Contract
Workable:         GET https://www.workable.com/api/accounts/{subdomain}?details=true   (follow 302)
```

- **Auth:** none.
- **Rate limits:** SmartRecruiters allows ≤10 requests/sec. The others are undocumented, so stay polite (≤1 request/sec per host).
- **Attribution:** link to the employer's hosted posting.

### 3. SAM.gov Opportunities: federal RFPs for Leta-the-business

```
GET https://api.sam.gov/opportunities/v2/search
  ?api_key={KEY}&postedFrom=MM/dd/yyyy&postedTo=MM/dd/yyyy   # range ≤ 1 year
  &ptype=o,k&state=VA&ncode=238210&limit=1000&offset=0
  # repeat for ncode 541512, 541519, 811210
```

- **Auth:** personal API key from SAM.gov.
- **Rate limits:** about 10 requests/day without a role (unverified for this API), so batch NAICS codes into a daily job, or request a system account for 1,000/day.
- **Attribution:** link to the SAM.gov notice. No attribution rule is documented.

### 4. Jooble: free secondary aggregator (needs written OK)

```
POST https://jooble.org/api/{API_KEY}
{"keywords":"contract field technician","location":"Lynchburg, VA","radius":"80","page":1,"ResultOnPage":50}
```

- **Auth:** key in the path; approved per country.
- **Rate limits:** 100 requests/day, so run a scheduled pull per metro and cache results.
- **Attribution:** link out through `link`, and get display and attribution terms confirmed in writing.

### 5. Careerjet v4: live pass-through search only (not stored)

```
GET https://search.api.careerjet.net/v4/query
  ?locale_code=en_US&keywords=field+technician&location={City}&contract_type=c
  &sort=date&page_size=100&page=1&user_ip={client_ip}&user_agent={client_ua}
Authorization: Basic base64("{API_KEY}:")
```

- **Requirements:** a declared static egress IP (proxy, since Firebase and Netlify are dynamic). Show results live, never warehouse them, and use tracking `url` links.

### 6. USAJOBS: free and permissive, a W-2 "bridge job" lane

```
GET https://data.usajobs.gov/api/search?JobCategoryCode=2210&LocationName={City, ST}&Radius=75&DatePosted=14&ResultsPerPage=500&Page=1
Host: data.usajobs.gov
User-Agent: {registered email}
Authorization-Key: {KEY}
```

- **Display:** label results as W-2 federal roles, attribute USAJOBS and link to the official announcement.

### Not recommended for ingestion (deep link or Launchpad instead)
- **Every B2B field marketplace:** login-walled, and several ban scraping outright.
- **Indeed, LinkedIn, ClearanceJobs, Upwork, Angi, Thumbtack:** their ToS prohibit automated access.
- **Dice and ZipRecruiter:** official no-auth MCP search servers exist. Their site terms still require written permission and don't license republishing, so **request partnerships** before any use.
- **RFPDB RSS:** crawling is banned, there's no republishing licence, and the feed is empty.
- **Public Bid Tracker:** no terms. Use its primary government sources instead.
