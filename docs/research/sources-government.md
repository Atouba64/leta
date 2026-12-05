# Government and defense procurement sources for Leta

Research date: 2026-12-04 (all `lastVerified` = 2026-12-04). HQ context: Lynchburg, VA.
Machine-readable registry: `packages/core/data/sources.government.json`.

**Legal posture applied.** We auto-ingest only when a source offers an official API, a feed (RSS, Atom, JSON, CSV or an open-data dataset), or a public listing whose terms allow automated access. Every other source gets a Guided Launchpad: step-by-step registration plus deep links. Anything not confirmed on an official page is marked "(unverified)".

## Summary table

| Source | Region | Listings visibility | API / feed | Integration mode |
|---|---|---|---|---|
| SAM.gov Contract Opportunities | US | public | Official keyed REST API v2 + nightly public CSV (no key) | **auto_ingest** |
| SBA SubNet | US | public | none | deep_link |
| APEX Accelerators (national) | US | n/a (counseling) | none | launchpad_only |
| Virginia APEX Accelerator (GMU) | VA | n/a (counseling) | none | launchpad_only |
| Georgia GPR + GA@WORK (replaced Team Georgia Marketplace) | GA | public | none (undocumented internal AJAX only) | deep_link |
| Virginia eVA / VBO | VA | public, behind a bot challenge | none; robots `Disallow: /` on the Ivalua host | deep_link |
| eVA Procurement Data (data.virginia.gov) | VA | public | CKAN API + CSV (ODC-BY), purchase orders only | **auto_ingest** (intelligence, not listings) |
| Virginia SBSD SWaM certification | VA | n/a | none | launchpad_only |
| Maryland eMMA | MD | public, behind a browser check | none; robots `Disallow: /` | deep_link |
| DC OCP Solicitations (PASS) | DC | public | ArcGIS REST JSON + CSV on Open Data DC (CC BY 4.0) | **auto_ingest** |
| DC DSLBD CBE certification | DC | n/a | none | launchpad_only |
| Public Bid Tracker (third party) | US | public | none | deep_link (reference/competitor) |
| City of Lynchburg Procurement | VA | public | none (email/SMS "Notify Me" only) | deep_link |
| Lynchburg City Schools (via City) | VA | public | none | deep_link |
| Bedford County | VA | public, returns 403 to bots | none | deep_link |
| Campbell County | VA | public (points to eVA) | none | deep_link |
| Amherst County (+ county schools) | VA | public | none (Notify Me) | deep_link |
| Central Virginia CC / VCCS SSC | VA | public (via eVA) | none | deep_link |
| Liberty University (BuyLU, Jaggaer) | VA | login_required | none | launchpad_only |
| University of Lynchburg | VA | not published | none | launchpad_only |
| GDIT (GD ESRP) | US | login_required | none | launchpad_only |
| Leidos Supplier Portal | US | login_required | none | launchpad_only |
| Booz Allen Supplier Portal | US | login_required | none | launchpad_only |
| CACI Supplier Network | US | login_required | none | launchpad_only |
| Lockheed Martin (Supplier Marketing Portal / Exostar) | US | login_required | none | launchpad_only |
| Montgomery County MD solicitations (bonus) | MD | public | Socrata SODA JSON | **auto_ingest** |

## Top findings

- **Four sources are legally auto-ingestible:**
  - **SAM.gov**, through the API and the public CSV extract.
  - **DC "Solicitations from PASS"**, CC BY 4.0, refreshed nightly.
  - **Montgomery County MD solicitations**, via Socrata.
  - **eVA purchase-order data** (ODC-BY). This is buyer and spend intelligence, not open bids.
- **The SAM.gov full Contract Opportunities CSV needs no API key.** It is about 241 MB, regenerated nightly around 04:30 GMT, includes the full description text, and is encoded Windows-1252. That avoids the 10 requests/day limit on personal keys.
- **SAM.gov API keys on personal accounts with no role get only 10 requests/day.** An account with a role on a registered entity gets 1,000/day. Keys must be rotated every 90 days.
- **Georgia's Team Georgia Marketplace is gone.** GA@WORK Marketplace for Suppliers (Jaggaer) replaced it on July 1, 2026. The GPR is still the public bid board.
- **eVA's VBO sits behind an AWS WAF bot challenge**, and the eVA Ivalua host's robots.txt is `Disallow: /`. eMMA's robots.txt is also `Disallow: /`. Neither can be scraped, so both are deep_link only.
- **Code-list corrections:**
  - **811212 no longer exists.** 2022 NAICS merged it into 811210.
  - **PSC J070 was retired on 2020-10-29.** The current labor codes for deskside and network field work are DE01 and DG01.
  - **7G21 is a product (hardware) code**, not a service code.
- **CMMC Phase II was suspended on July 13, 2026.** Primes still ask suppliers for at least a Level 1 self-assessment in SPRS. Lockheed has required it of all active suppliers since its April 2026 notice.
- **Several supplier URLs have changed:**
  - Lockheed's "Supplier Marketing Portal" is now a Podio webform.
  - Booz Allen's `doingbusiness.bah.com` no longer resolves; `supplier.bah.com` replaces it.
  - SBA SubNet moved to `legacy.sba.gov`.

---

## Federal

### SAM.gov (registration + Contract Opportunities)

**Listings and access**
- The public search lives at `https://sam.gov/search/?index=opp`. robots.txt disallows `/search/`, so don't crawl it.
- The public notice page for any notice is `https://sam.gov/opp/{noticeId}/view` (confirmed, returns 200).
- The Terms of Use ([sam.gov/about/terms-of-use](https://sam.gov/about/terms-of-use)) say:
  - "With permission, you may use software to connect to some SAM.gov data", meaning through the open.gsa.gov APIs.
  - "Automated data gathering, web scraping tools are prohibited."
  - "Do not use your SAM.gov login for data mining, bots."
  - "Do not share your individual account API key."
  - "Update your API key and system account password every 90 days."
  - The rule against redistributing data outside the U.S. Government covers FOUO and sensitive APIs only, not public opportunity data.

**API and extract**
- Get Opportunities Public API v2: [open.gsa.gov/api/get-opportunities-public-api](https://open.gsa.gov/api/get-opportunities-public-api/). Full details are in the connector spec below.
- Public extract files are listed on the [data.gov catalog entry](https://catalog.data.gov/dataset/contract-opportunities-from-sam-gov) and the [SAM data services page](https://sam.gov/data-services/Contract%20Opportunities?privacy=Public).

**Registration**
1. Create a Login.gov account.
2. Start at [sam.gov/workspace/em/getstarted](https://sam.gov/workspace/em/getstarted) and choose **Register Entity**. "UEI only" does not let you bid.
3. Prepare everything on the [entity checklist (PDF)](https://sam.gov/sites/default/files/2024-11/entity-checklist.pdf):
   - legal name and physical address exactly as the IRS has them
   - TIN or EIN
   - EFT bank details
   - NAICS codes
   - points of contact
   - reps and certs
4. Track progress on the [status tracker](https://sam.gov/content/status-tracker).
5. Renew every 365 days ([sam.gov/content/entity-registration](https://sam.gov/content/entity-registration)).

**Fees and timing**
- **Free.** GSA: "You do not need to pay a third party to complete your registration" ([gsa.gov](https://www.gsa.gov/small-business/register-your-business)).
- **Watch for scams.** Lookalike "registration" emails and fake "vendor credentialing fees" are known schemes. See the SAM [phishing alert](https://sam.gov/alerts/recognize-and-avoid-phishing-emails).
- **Timing.** SAM says up to about 10 business days. NIH's 2026-2027 guide says allow 12-15 business days ([PDF](https://www.csr.nih.gov/bpahat/Docs/GettingStarts-QuickStartGuideForContractRegistrations20262027.pdf)).
- Whether a notarized entity-administrator letter is still required is (unverified).

**Payment terms:** Prompt Payment Act, about 30 days after a proper invoice (FAR 52.232-25). This depends on the contract (unverified for any specific award).

### SBA SubNet

- [www.sba.gov/subnet](https://www.sba.gov/subnet) redirects to `legacy.sba.gov/.../subcontracting-opportunities`.
- **Deep link (verified):** `...subcontracting-opportunities?state={ST|All}&keyword={q}`.
- On 2026-12-04 there were about 9 pages of 10 listings, mostly construction. The only Virginia listing was the City of Lynchburg CSO 70 sewer project.
- Primes post listings by emailing subcontracting@sba.gov.
- No API, no feed, and no SubNet-specific automated-access terms.
- **Mode:** deep_link, checked monthly.

### APEX Accelerators (national) and Virginia APEX Accelerator

**National program**
- DoD (Department of War) Office of Small Business Programs funds it. It was the PTAP until 2022.
- Directory: [apexaccelerators.us](https://www.apexaccelerators.us/).

**Virginia APEX Accelerator**
- Hosted by George Mason University: [virginiaapex.org](https://virginiaapex.org/).
- Lynchburg City and Amherst, Bedford and Campbell counties are in its coverage list ([locations](https://virginiaapex.org/about/locations/)).
- Offices are in Fairfax, Fredericksburg and Virginia Beach. There is no Lynchburg office.
- Contact: apex@gmu.edu, (703) 277-7750.
- **Signup:** [virginiaapex.ecenterdirect.com/signup](https://virginiaapex.ecenterdirect.com/signup?reset=1).
- **Counseling** ([counseling page](https://virginiaapex.org/services/counseling/)):
  - free for qualifying Virginia-based businesses
  - by appointment
  - clients complete a quarterly survey and report awards
  - covers SAM registration, SWaM/micro certification, bid preparation and capability statements
- **Mode:** launchpad_only.

## Virginia

### eVA (incl. Virginia Business Opportunities, VBO)

**Platform and registration**
- eVA runs on Ivalua and has been operated by CGI since May 2022.
- Register at [procure.cgieva.com/.../registration_extranet_manage](https://procure.cgieva.com/page.aspx/en/sup/registration_extranet_manage), linked from [eva.virginia.gov/register-now.html](https://eva.virginia.gov/register-now.html).
- [QRG PDF](https://dgs.virginia.gov/globalassets/business-units/dps/documents/vendors/newsupplierregistrationqrg101922pdf.pdf).
- Registration requires:
  - accepting the vendor Memorandum of Agreement
  - an EIN or SSN
  - NIGP commodity codes ([lookup](https://logi.cgieva.com/External/rdPage.aspx?rdReport=Public.Reports.Report9004_Data))
  - a signed [COVA Substitute W-9](https://www.doa.virginia.gov/forms/CVG/W9_COVSubstitute.pdf); eVA says registration "is not considered complete" without it

**Fees**
- "Free to join" ([i-sell-to-virginia](https://eva.virginia.gov/i-sell-to-virginia.html)). Registration fees were discontinued 07/01/2009.
- The vendor transaction fee is **1% per order received**:
  - capped at **$500/order** for SBSD-certified small businesses
  - capped at **$1,500/order** for everyone else
  - billed bi-monthly
- Source: [FAQ PDF](https://dgs.virginia.gov/globalassets/business-units/dps/documents/billing/Frequently-Asked-Questions-FAQ-07-01-2014.pdf). The [fee schedule](https://dgs.virginia.gov/globalassets/business-units/dps/documents/billing/Current-eVA-Fees-Effective-07-01-2014.pdf) dated 07/01/2014 is still linked as "Current eVA Fees" on [eva-billing](https://eva.virginia.gov/eva-billing.html).
- Customer Care: 866-289-7367.

**Purchase thresholds** ([i-sell-to-virginia](https://eva.virginia.gov/i-sell-to-virginia.html))

| Amount | Method |
|---|---|
| $10K or less | Single quote from a small business |
| $10K-$100K | Unsealed bidding |
| Over $100K | Sealed bidding |

**VBO listings and automated access**
- Listings are at [mvendor.cgieva.com/Vendor/public/AllOpportunities.jsp](https://mvendor.cgieva.com/Vendor/public/AllOpportunities.jsp), linked from [eva.virginia.gov/search.html](https://eva.virginia.gov/search.html).
- The page has some filters (`?status=Open`, `&category=...`), but there is no stable keyword template, so `searchUrlTemplate` is null.
- Non-browser clients get an AWS WAF challenge (HTTP 202 `x-amzn-waf-action: challenge`, or 403).
- The Ivalua host's robots.txt is `Disallow: /`.
- No API, feed or published automated-access terms were found.
- **Mode:** deep_link.

**Payment terms (unverified):** The Virginia Public Procurement Act's prompt-payment sections (Va. Code 2.2-4352/4354) set about 30 days for state agencies and 45 days for localities.

### eVA Procurement Data (open data)

- [eva-open-data](https://eva.virginia.gov/eva-open-data.html) points to DGS datasets on data.virginia.gov (CKAN):
  - `eva-procurement-data-2026-virginia`: licence `odc-by`, about 1 GB, modified 2026-12-04.
  - `eva-procurement-data-2027`: licence "notspecified", about 381 MB.
  - CKAN API (confirmed): `https://data.virginia.gov/api/3/action/package_show?id=eva-procurement-data-2026-virginia`.
  - 2026 CSV: [download link](https://data.virginia.gov/dataset/e6f7f6ba-23a1-4423-93cd-31697b89a26f/resource/76f6831d-fac7-4c1f-8313-cc7ff238ddca/download/eva_procurement_data_2026.csv).
- **These are purchase-order lines, not solicitations.** Columns include:
  - Entity_Description
  - NIGP_# and NIGP_Description
  - Item_Description
  - Line_Total
  - Ordered_Date
  - SWAM_* flags
  - Vendor_Name, plus vendor city and state
- **Use:** buyer and spend intelligence. For example, "which Lynchburg-area entities bought NIGP 920/939 services, from whom, and for how much."
- **Connector notes:**
  - The HTML dataset pages return 403 to bots, but the CKAN API and the downloads work.
  - Stream the CSV; don't load it into memory.
  - Re-pull only when `metadata_modified` changes.
  - Credit DGS / data.virginia.gov (ODC-BY).
  - Treat the 2027 dataset's unspecified licence as (unverified) until DGS clarifies.

### SBSD SWaM certification

**Eligibility** ([swam](https://sbsd.virginia.gov/certification-division/swam/), [FAQ](https://sbsd.virginia.gov/certification-division/faqs/))
- Small: at least 51% owned and controlled by U.S. citizens or legal resident aliens, AND either 250 or fewer employees or 3-year average gross receipts of $10M or less.
- Micro: a certified small business with 25 or fewer employees and $3M or less in average revenue.

**Process and terms**
- Apply at [certification-app.sbsd.virginia.gov/boLogin](https://certification-app.sbsd.virginia.gov/boLogin).
- [Documents list (PDF)](https://sbsd.virginia.gov/wp-content/uploads/Documents/ImportantFormsSWaM/SWaM-Documents-Required.pdf): tax returns, 941s, owner resumes, proof of investment.
- No cost. No notarization for SWaM.
- Takes about 60 business days; valid 5 years.
- Track at [status search](https://directory.sbsd.virginia.gov/#/status-search).
- Phishing note: official mail comes only from `@sbsd.virginia.gov`.

**Benefit:** the $500 eVA fee cap, a listing in the SWaM directory, and small/micro set-asides. The exact micro set-aside thresholds are (unverified).

## Georgia

### GPR + GA@WORK (replaced Team Georgia Marketplace)

**GA@WORK Marketplace for Suppliers**
- Launched July 1, 2026, and "Replaces Team Georgia Marketplace" (DOAS [huddle PDF](https://doas.ga.gov/sites/default/files/2026-06/GAWORK%20Procurement%20Huddle_05272026.pdf)).
- Supplier registration: [app01.jaggaer.com/...CustOrg=Georgia](https://app01.jaggaer.com/apps/Router/SupplierLogin?CustOrg=Georgia).
- Registration needs ([how-to](https://doas.ga.gov/state-purchasing/how-to/how-to-get-a-contract-with-the-state)):
  - Tax ID or SSN
  - NIGP codes
  - gross receipts
  - designations
  - a business email
- No fee is stated (likely free; unverified).

**GPR**
- [ssl.doas.state.ga.us/gpr/index](https://ssl.doas.state.ga.us/gpr/index). "No logon or password is required to view" ([GPR overview](https://doas.ga.gov/state-purchasing/georgia-procurement-registry-local-governments/gpr-overview)).
- Covers state and local (city, county, K-12) bids.
- **Automated access:** the page uses an undocumented internal `./eventSearch` AJAX call. There is no API, feed or ToS for automation, so don't scrape it.
- **Deep links:** individual events at `/gpr/eventDetails?eSourceNumber={key}&sourceSystemType={id}`. No keyword URL template.
- **Mode:** deep_link.

## Maryland

### eMMA

- **Listings:** public browse at [emma.maryland.gov/.../request_browse_public](https://emma.maryland.gov/page.aspx/en/rfp/request_browse_public).
- **Registration:** [registration_extranet_manage](https://emma.maryland.gov/page.aspx/en/sup/registration_extranet_manage).
  - "Registration is free" ([procurement.maryland.gov](https://procurement.maryland.gov/?p=348)).
  - Notifications are sent by commodity code.
  - Small Business Reserve self-certification is done inside eMMA. MBE certification is separate, through MDOT.
- **Automated access:** robots.txt is `User-agent: * / Disallow: /`, and the page runs a browser check. No eMMA open-data dataset was found.
- **Mode:** deep_link.

### Montgomery County MD solicitations (bonus)

- Socrata dataset [di6a-s568](https://data.montgomerycountymd.gov/d/di6a-s568), "Active Solicitations by Issuance Date DESC".
- API: `https://data.montgomerycountymd.gov/resource/di6a-s568.json` ([SODA docs](https://dev.socrata.com/foundry/data.montgomerycountymd.gov/di6a-s568)).
- Updated daily, with about 30 active rows.
- Fields: status, type, number, description, issuancedate, closingdate, cancelledpostponed, construction, lsbrpindicator, buyer, department, deptcontact.
- The licence field is empty, so check dataMontgomery's terms before redistributing (unverified).
- **Mode:** auto_ingest.

## District of Columbia

### OCP solicitations / eSourcing

**Portal and registration**
- Public portal: [contracts.ocp.dc.gov/solicitations/search](https://contracts.ocp.dc.gov/solicitations/search).
  - It is an Angular app with an undocumented internal `/api/`. Do not use that.
- Vendor registration in eSourcing ([ocp.dc.gov/node/557762](https://ocp.dc.gov/node/557762)):
  - one account per TIN; check first for a placeholder account
  - finish 24-48 business hours before a deadline
  - OCP notes browser and OS limits
- Award requirements ([requirements page](https://ocp.dc.gov/page/requirements-doing-business-district)):
  - Tax ID and D&B number
  - a business license
  - DC tax and unemployment compliance for awards over $100K
- Whether eSourcing runs on SAP Ariba underneath is (unverified).

**Open data: the auto-ingest path**
- "Solicitations from PASS" on [Open Data DC](https://opendata.dc.gov/datasets/b8b18bf60f214460a827f8da7e28daae), **CC BY 4.0**, refreshed nightly.

**DC connector notes**
- **Endpoint:** `GET https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Government_Operations/MapServer/19/query?where=EVENTDISPLAYSTATUS%3D%27OPEN%27&outFields=*&f=json`
  - Use `f=json`; `f=geojson` fails.
  - `maxRecordCount` is 1000. Page with `resultOffset` / `resultRecordCount`.
- **CSV alternative:** `https://hub.arcgis.com/api/v3/datasets/b8b18bf60f214460a827f8da7e28daae_19/downloads/data?format=csv&spatialRefId=4326`.
- **De-duplicate:** there is one row per NIGP code, so dedupe on `SOLICITATIONNUMBER`. On 2026-12-04, 41 OPEN rows collapsed to 24 solicitations. The dataset has 25,461 rows in total.
- **Field mapping:**

| Source field | Leta field |
|---|---|
| `SOLICITATIONTITLE` | title |
| `AGENCY_NAME` | poster.name |
| `ISSUANCEDATE` | postedAt |
| `CLOSEDATE` | expiresAt |
| `SOLICITATIONNUMBER` | identifiers.solicitationNumber |
| `SYNOPSIS` | summary |
| `MARKETTYPE` (Open/Set Aside) | requirements note |
| `NIGPCODE` / `NIGPCODEDESCRIPTION` (aggregated) | filters |

- **Location:** fixed `location = {city:'Washington', state:'DC'}`.
- **externalUrl:** the public OCP portal search. A per-solicitation deep link is (unverified).
- **Attribution:** credit "Open Data DC / OCP, CC BY 4.0".

### DSLBD Certified Business Enterprise (CBE)

**Eligibility** ([new applicants](https://dslbd.dc.gov/page/new-applicants), [FAQ](https://dslbd.dc.gov/page/certification-faqs))
- The principal office must be in DC.
- The business must also meet one of four 50%+ DC tests (employees, owners, assets or receipts).
- For-profit only; no reciprocity with other jurisdictions.

**Process:** register in [DES](https://des.dslbd.dc.gov/Registration). Review takes up to 45 business days; certification lasts 3 years. No fee is stated.

**Leta (HQ in Virginia) does not qualify.** Show this only to DC-based users.

## Third-party aggregator

### Public Bid Tracker

- [publicbidtracker.com](https://publicbidtracker.com/) is an independent WordPress aggregator, "not a government site".
- Free, with no registration.
- Covers OR, WA, CA, FL, TX, GA (GPR), VA (eVA), PA and AZ daily, plus USAspending federal awards. It showed about 502 Virginia open bids on 2026-12-04.
- No API, RSS or CSV, and no terms page. It only exposes a stats JSON at `/stats/`.
- Search template: `https://publicbidtracker.com/?s={q}`.
- On 2026-12-04, curl from our host got empty replies while WebFetch worked, which suggests bot filtering.
- **Mode:** deep_link / competitor reference. Don't ingest its derived data; link to the official portals instead.

## Lynchburg-area local buyers

### City of Lynchburg (also buys for Lynchburg City Schools)

**Pages**
- Procurement: [lynchburgva.gov/332/Procurement](https://www.lynchburgva.gov/332/Procurement).
- Bid Postings: [Bids.aspx](https://www.lynchburgva.gov/Bids.aspx).
- Current solicitations: [Current Solicitations](https://www.lynchburgva.gov/331/Current-Solicitations).
- On 2026-12-04, open bids included the CSO 70 sewer project (2027-027, closing 12/8/2026), Municipal Sidewalks (2027-037) and a TSA exit lane.

**Vendor steps**
- Submit the [Vendor Registration Form](https://lynchburgva-prod-procurement.app.transform.civicplus.com/forms/48923).
- Subscribe to bid alerts via [Notify Me](https://www.lynchburgva.gov/list.aspx?Mode=Subscribe).

**Automated access**
- The CivicPlus RSS has no bids feed.
- robots.txt: `Content-Signal: search=yes, ai-train=no, use=reference`, and it blocks AI crawlers.
- **Mode:** deep_link. Any snippet indexing needs legal review first.

**Contact:** Procurement Division, 900 Church St, 3rd floor, 434-455-3970.

### Lynchburg City Schools

- Purchasing runs through the City Procurement Division ([lcsedu.net/node/122](https://lcsedu.net/node/122)).
- Purchase-order [terms PDF](https://lcsedu.net/sites/default/files/pdfs/finance/lcs-purchase-orders-terms-and-conditions.pdf).
- Whether LCS also posts on eVA is (unverified).

### Bedford County

- [Solicitations page](https://www.bedfordcountyva.gov/government/departments-and-offices-e-n/finance/solicitations).
- The site returns 403 to non-browser clients.
- Per IFB language, solicitations are also posted on eVA (unverified per bid).
- Finance: (540) 586-7729.

### Campbell County

- [Bids and RFPs](https://www.campbellcountyva.gov/268/Bids-and-RFPs) tells vendors to register in eVA for notifications.
- The [Purchasing page](https://www.campbellcountyva.gov/267/Purchasing) has the W-9 Vendor Enrollment and ACH forms.
- Contact: (434) 332-9670, purchasing@campbellcountyva.gov.
- An FY26 county-wide fiber-optic RFP shows cabling demand.

### Amherst County

- [RFPs & Bids](https://www.amherstcountyva.gov/275/RFPs-Bids) and [Bid Postings](https://www.amherstcountyva.gov/Bids.aspx), with Notify Me alerts.
- No open bids on 2026-12-04.
- Purchasing (434-946-9308) buys for both the county and the schools.

### Central Virginia Community College

- [CVCC0069](https://centralvirginia.edu/policies-procedures/CVCC0069) requires eVA VBO posting for small purchases over $5K. IT purchases follow VCCS IT policies.
- System-wide solicitations: [VCCS Shared Services Center](https://www.ssc.vccs.edu/procurement/vccs-contract-list-and-solicitations/) and its [vendor info](https://www.ssc.vccs.edu/procurement/information-for-vendors/) page.
- Coverage comes through eVA.

### Liberty University (private)

- **Supplier portal:** BuyLU, on Jaggaer, at [solutions.sciquest.com/...CustOrg=Liberty](https://solutions.sciquest.com/apps/Router/SupplierLogin?CustOrg=Liberty). Required for all new vendors since July 1, 2025.
- **Documents:** W-9, a COI if applicable, and the ePayables form for ACH ([vendor page](https://www.liberty.edu/finance-admin/procurement/?p=38), [portal manual](https://www.liberty.edu/finance-admin/procurement/wp-content/uploads/sites/135/LU-Supplier-Portal-Manual.pdf)).
- **Terms:** Net 30; Paymode-X payments from August 2026.
- **Contact:** suppliermanagement@liberty.edu, (434) 592-3053.
- No public bid board.

### University of Lynchburg (private)

- No public supplier page or bid board was found.
- Contact: Director of Purchasing and Logistics, Cynthia L. Ponton ([staff page](https://www.lynchburg.edu/staff/cynthia-l-ponton/)). Main line 434.544.8100.
- Relationship-based.

## Defense primes

These are launchpad_only. Common prerequisites across all of them:
- active SAM registration with UEI and CAGE
- accurate NAICS codes
- a capability statement
- CMMC status in [SPRS](https://www.sprs.csd.disa.mil/): Level 1 self-assessment for FCI, Level 2 for CUI
- DFARS 252.204-7012 compliance, including 72-hour incident reporting, when CUI is involved

**CMMC status**
- DoW suspended Phase II (Level 2 C3PAO / Level 3 by default, planned for Nov 10, 2026) on July 13, 2026.
- Only Level 1 and Level 2 self-assessments may be required for now.
- Sources: the dodcio.defense.gov "Implementing Suspension of CMMC Phase II" memo and a business.defense.gov article. Both block automated fetches, so these facts were confirmed via search excerpts (treat as partially unverified).
- No reinstatement had been reported as of October 2026 (unverified for November-December).
- Primes can impose their own requirements.

### GDIT
- Register in the **GD Enterprise Supplier Registration Portal**: [suppliers.gendyn.com](https://suppliers.gendyn.com/Default.aspx), linked from [GDIT register page](https://www.gdit.com/about-gdit/doing-business-with-gdit/small-business-partners-suppliers/register/). Registering does not make you an approved supplier.
- GDIT's [CMMC page](https://www.gdit.com/about-gdit/doing-business-with-gdit/cmmc/) lists the phases and the 72-hour incident reporting rule. It also mentions the DoW LYNX supplier-readiness platform, launched in January 2026.
- Advice: use precise capability keywords, then contact the small business team.

### Leidos
- [Supplier Portal](https://supplier-portal.leidos.com) (Ivalua) plus a small-business interest form on [Small Business Relationships](https://www.leidos.com/suppliers/small-business-relationships).
- CMMC/CIRCIA requirements: [doing business](https://www.leidos.com/suppliers/doing-business-with-leidos).
- Registering does not guarantee work.

### Booz Allen Hamilton
- "Register My Business" goes to [supplier.bah.com](https://supplier.bah.com/), linked from the [small business program](https://www.boozallen.com/menu/suppliers-and-small-businesses/small-business-program.html) page.
- The old `doingbusiness.bah.com` no longer resolves.
- Consulting-heavy, so fewer field-service subcontracts.

### CACI
- [CACI Supplier Network](https://supplier.caci.com/) (Ivalua P2P).
- [Small Business Advocacy Office](https://www.caci.com/small-business-advocacy-office) and [supply chain](https://www.caci.com/supply-chain) pages cover DFARS cyber, CMMC per contract, NIST 800-171 and DCAA readiness.
- Two PDFs linked from CACI's pages (a small business brochure and the 2020 supplier cyber requirements) returned 404 on 2026-12-04.

### Lockheed Martin
- **Supplier Marketing Portal:** a [Podio webform](https://podio.com/webforms/8182136/612474). Lockheed says there is "no guaranteed way" in.
  - Records are kept about 5 years.
  - Most opportunities are invitation-only, with no set-asides.
- **April 6, 2026 notice** ([link](https://www.lockheedmartin.com/en-us/suppliers/news/features/2026/cybersecurity-cmmc.html)):
  - All active suppliers must document CMMC status: at least Level 1 (Self) in SPRS, and Level 2 when CUI is involved.
  - Suppliers share that status through the Exostar Supplier Management Cybersecurity Compliance Attestation.
  - SMS OTP is no longer accepted for Exostar 2FA.
- **[FAQ](https://www.lockheedmartin.com/en-us/suppliers/faqs/doing-business.html):**
  - The NAICS code used for a procurement must be in your Exostar profile; otherwise the buy counts as large-business.
  - WOSB/VOSB status must be SBA-certified from Feb 1, 2026 (from search; treat as unverified).

## Codes

The full list is in the `_codes` object at the end of the JSON file.

**NAICS (2022) with SBA size standards** (13 CFR 121.201, eCFR current as of 2026-12-03)

| Code | Title | Size standard |
|---|---|---|
| 541512 | Computer Systems Design Services | $34.0M |
| 541513 | Computer Facilities Management Services | $37.0M |
| 541519 | Other Computer Related Services | $34.0M (IT VAR exception: 150 employees) |
| 811210 | Electronic and Precision Equipment Repair and Maintenance | $34.0M |
| 238210 | Electrical Contractors and Other Wiring Installation Contractors | $19.0M |
| 561621 | Security Systems Services (except Locksmiths) | $25.0M |
| 517111 | Wired Telecommunications Carriers | 1,500 employees |
| 517810 | All Other Telecommunications | $40.0M |
| 423430 | Computer and Computer Peripheral Equipment and Software Merchant Wholesalers | 250 employees |

- **811212 is not a valid 2022 code.** It was merged into 811210.
- The SAM API's `ncode` parameter takes one code per request, up to 6 digits.

**PSC** (GSA PSC Manual, [April 2025 spreadsheet](https://www.acquisition.gov/sites/default/files/manual/PSC%20April%202025.xlsx))
- **Core labor codes:** DE01 (End User / Help Desk / Workspace) and DG01 (Network Support).
- **Also relevant:** DE02, DC01, DD01, J059/N059 and J063/N063.
- **Product codes, not services:** 7E20 and 7G21.
- **Low relevance:** DA01 (application development).
- **Retired 2020-10-29:** J070, N070, K070, J058/N058 and J060/N060. Filter on these only for historical data.

**NIGP** (for eVA, GPR, eMMA and DC; titles as seen in DC PASS data, so confirm in each portal's lookup)

| Code | Title |
|---|---|
| 920-31 | Installation of Computers, Peripherals, and Related Equipment |
| 920-37 | Networking Services |
| 920-47 | Support Services, Computer |
| 920-66 | System/Network Administration |
| 939-21 | Computer Maintenance and Repair |
| 939-72 | Telecom Equipment Maintenance and Repair |
| 838-83 | Network Monitoring/Surveillance Products |
| 958-23 | Computer Management Services |

---

## SAM.gov API connector spec

There is an existing connector at `services/aggregator/src/connectors/sam.js`. "Deltas vs current code" at the end lists the changes this spec recommends.

### Sources of truth

1. **Primary: the nightly public CSV, with no key and no quota.**
   - Stable URL: `GET https://sam.gov/api/prod/fileextractservices/v1/api/download/Contract%20Opportunities/datagov/ContractOpportunitiesFullCSV.csv?privacy=Public`. It 302-redirects to a signed S3 URL.
   - Direct object: `https://falextracts.s3.amazonaws.com/Contract%20Opportunities/datagov/ContractOpportunitiesFullCSV.csv`.
   - Listing: `https://sam.gov/api/prod/fileextractservices/v1/api/listfiles?domain=Contract%20Opportunities/datagov&privacy=Public`.
   - The file is about 241 MB (240,981,436 bytes on 2026-12-04). It is regenerated nightly; Last-Modified was 04:30 GMT.
   - Encoding is **Windows-1252**, not UTF-8 (for example, byte 0x96 for en dash). Decode as cp1252.
   - Columns:
     - NoticeId, Title, Sol#
     - Department/Ind.Agency, CGAC, Sub-Tier, FPDS Code, Office, AAC Code
     - PostedDate, Type, BaseType, ArchiveType, ArchiveDate
     - SetASideCode, SetASide
     - ResponseDeadLine (ISO with offset, e.g. `2026-12-09T09:00:00-06:00`)
     - NaicsCode, ClassificationCode
     - PopStreetAddress, PopCity, PopState, PopZip, PopCountry
     - Active
     - AwardNumber, AwardDate, Award$, Awardee
     - PrimaryContact{Title,Fullname,Email,Phone,Fax}, SecondaryContact*
     - OrganizationType, State, City, ZipCode, CountryCode
     - AdditionalInfoLink
     - Link (`https://sam.gov/workspace/contract/opp/{id}/view`)
     - Description (inline text)
   - Use a conditional GET with `If-Modified-Since` / ETag on the S3 object, stream-parse, and filter while parsing.
2. **Secondary: the Get Opportunities Public API v2, for intra-day freshness.**

### Endpoint and auth
- Production: `GET https://api.sam.gov/opportunities/v2/search`
- Alpha (test): `GET https://api-alpha.sam.gov/opportunities/v2/search`. This needs an alpha.sam.gov account key.
- **Auth:** query parameter `api_key` (OpenAPI `in: query`).
  - A header form (`X-Api-Key`) is not documented. (unverified)
  - api.data.gov keys do not work.
- **Getting a key:**
  1. Sign in to SAM.gov.
  2. Go to Account Details (`https://sam.gov/workspace/profile/account-details`).
  3. Find the "Public API Key" field and request a key.
  4. Enter the one-time password emailed to you to reveal it.

### Parameters

| Param | Req | Notes |
|---|---|---|
| `api_key` | yes | Public API key |
| `postedFrom`, `postedTo` | yes | `MM/dd/yyyy`; range must be 1 year or less |
| `limit` | yes* | 0-1000, default 1. *The table says optional, the OpenAPI says required. Always send it. |
| `offset` | yes* | "Indicates the page index. Default offset starts with 0." Whether this is a page number or a record offset is (unverified); see Pagination. |
| `ptype` | no | Array (`collectionFormat: multi`), so repeat the param: `&ptype=o&ptype=k`. Codes are in the table below. f and l are retired. |
| `solnum`, `noticeid`, `title` | no | Exact or keyword filters |
| `state`, `zip` | no | Place of performance |
| `ncode` | no | One NAICS code, up to 6 digits |
| `ccode` | no | One PSC ("Classification Code") |
| `typeOfSetAside`, `typeOfSetAsideDescription` | no | Codes are listed below |
| `rdlfrom`, `rdlto` | no | Response deadline range, `MM/dd/yyyy` |
| `organizationCode`, `organizationName` | no | `deptname` and `subtier` are deprecated |
| `status` | no | Documented as "coming soon" |

**`ptype` codes**

| Code | Notice type |
|---|---|
| u | Justification (J&A) |
| p | Presolicitation |
| a | Award |
| r | Sources Sought |
| s | Special Notice |
| o | Solicitation |
| g | Sale of Surplus |
| k | Combined Synopsis/Solicitation |
| i | Intent to Bundle |

**Set-aside codes:** SBA, SBP, 8A, 8AN, HZC, HZS, SDVOSBC, SDVOSBS, WOSB, WOSBSS, EDWOSB, EDWOSBSS, LAS, IEE, ISBEE, BICiv, VSA, VSS.

### Example request
```
GET https://api.sam.gov/opportunities/v2/search?api_key=${SAM_API_KEY}&postedFrom=12/03/2026&postedTo=12/04/2026&limit=1000&offset=0&ptype=o&ptype=k&ptype=r&ptype=p&ptype=s
```
```bash
curl -s "https://api.sam.gov/opportunities/v2/search?api_key=$SAM_API_KEY&postedFrom=12/03/2026&postedTo=12/04/2026&limit=1000&offset=0&ptype=o&ptype=k" | jq '.totalRecords, .opportunitiesData[0].noticeId'
```

### Response
- **Top level:** `totalRecords`, `limit`, `offset`, `opportunitiesData[]`, `links`.
- **Per notice:**
  - `noticeId`, `title`, `solicitationNumber`
  - `fullParentPathName`, `fullParentPathCode`
  - `postedDate`, `type`, `baseType`, `archiveType`, `archiveDate`
  - `typeOfSetAside`, `typeOfSetAsideDescription`
  - `responseDeadLine` (the docs table misspells it `reponseDeadLine`; read both)
  - `naicsCode`, `classificationCode`
  - `active` ("Yes"/"No")
  - `award{number, amount, date, awardee{name, ueiSAM, location}}`
  - `pointOfContact[]`
  - `description`
  - `organizationType`, `officeAddress`
  - `placeOfPerformance{streetAddress, city{code,name}, state{code,name}, country{code,name}, zip}`
  - `additionalInfoLink`, `uiLink`, `links`, `resourceLinks`
- **`description` is a URL, not text**, e.g. `https://api.sam.gov/prod/opportunities/v1/noticedesc?noticeid=...`. Appending `&api_key=` and fetching it costs one request. Fetch descriptions only for notices that pass filters, and only when they are not already in the CSV.
- **`uiLink`:** the docs say "To view the opportunity on UI, user must have either a contracting officer or a Contracting Specialist role." Always build the public link yourself: `https://sam.gov/opp/{noticeId}/view` (confirmed, returns 200).
- **Freshness:** the API returns only the latest active version of each notice. "All active notices ... are updated daily and all archived notices ... weekly."

### Pagination
- Loop until `fetched >= totalRecords` or a page returns fewer than `limit` rows.
- The docs call `offset` a "page index". Before relying on it, test once against alpha or prod with `limit=5`: compare `offset=1` against `offset=5`.
  - If `offset=1` returns rows 6-10, it is a page index: `offset = page`.
  - Otherwise it is a record offset: `offset = page * limit`.
- Make this a config flag (`offsetMode: 'page' | 'record'`) and add a regression test.

### Rate limits

The Opportunities page only says the daily limit depends on the account's role. The figures below are from the "API Key Rate Limits" table on the [Entity API page](https://open.gsa.gov/api/entity-api/), which applies across SAM public APIs.

| Account type | Requests/day |
|---|---|
| Non-federal user, no role (personal key) | **10** |
| Non-federal user with a role in SAM | 1,000 |
| Federal user | 1,000 |
| Non-federal system account | 1,000 |
| Federal system account | 10,000 |

- **Getting 1,000/day:** an account gets a role by being tied to a registered entity, so Leta should finish its own entity registration and generate the key from an account that holds a role on it. The exact mechanics are (unverified).
- **System accounts** need a System ID, permissions, an IP allowlist and GSA approval.
- **Over-limit behavior:** the docs list only 200/400/401/403/404/500. Whether going over returns HTTP 429 or 403 is (unverified). Treat 429 and 403 after earlier successes as "budget exhausted" and stop until the next UTC day.

### Errors

| Code | Meaning / message | Action |
|---|---|---|
| 400 | "Limit valid range is 0-1000", "Invalid Date Entered. Expected date format is MM/dd/yyyy", "PostedFrom and PostedTo are mandatory", "Date range must be 1 year(s) apart" | Fix the request (a bug) |
| 401/403 | "An invalid api_key was supplied" / "No api_key was supplied" | Key expired or wrong. Page the on-call owner and pause the connector. |
| 404 | No data, or "Description Not Found" | Treat as an empty result |
| 500 | Server error | Retry with backoff, at most 2 times, and count retries against the budget |

**Observed behavior differs from the docs.** On 2026-12-04, with a missing, fake or invalid key, `api.sam.gov` returned **HTTP 404 with an empty body** (`server: istio-envoy`), not the documented 401/403 JSON. That happened for every path we tried, including `/opportunities/v2/search`, `/prod/opportunities/v2/search`, `/entity-information/v3/entities` and the gateway root, and on alpha too. We could not confirm the live endpoint without a real key.

So the connector should:
- treat an **empty-body 404 on the first call of a run** as an auth/config failure, not "no data"
- add a smoke test with the real key (`limit=1`) before enabling the schedule

The SAM.gov web UI calls an internal search API (`sam.gov/api/prod/sgs/v1/search/...`) that answers without a key. Don't use it: it is not a published API, and the Terms of Use prohibit automated data gathering.

### Ingest algorithm (quota-safe)

1. **Nightly, around 06:00 ET:** download the CSV with a conditional GET.
   - Stream rows.
   - Keep rows where all of these hold:
     - `Active = Yes`
     - `Type` is one of Solicitation, Combined Synopsis/Solicitation, Sources Sought, Presolicitation or Special Notice
     - `NaicsCode` is in the Leta list, or `ClassificationCode` is in the Leta PSC list
   - Keep all matching places of performance. Rank by `PopState` (VA > DC/MD/NC/WV > rest) instead of excluding.
   - Upsert by `NoticeId`.
   - Mark previously seen notices that are missing or `Active = No` as closed.
2. **Intra-day, every 6 hours:** run the API.
   - One unfiltered window query (no `ncode`), with `postedFrom` = yesterday and `postedTo` = today, `limit=1000`, and `ptype` o/k/r/p/s.
   - Paginate, then filter NAICS/PSC/state locally.
   - A day usually fits in 1-3 pages. The daily SAM notice volume behind that estimate is (unverified).
   - This costs about 4 runs × 1-3 calls = 4-12 requests/day, so it needs the 1,000/day tier. On a 10/day personal key, run the CSV path only, plus at most one API run per day.
3. **Descriptions:** use the CSV `Description` text when available. Call `noticedesc` only for new matched notices, with a per-day cap (e.g. 100).
4. **Dedupe** on `noticeId`. Amendments keep the same `noticeId` in the API ("latest active version"), so a `contentHash` change means "updated".

### Field mapping (to `createJob()` input in `packages/core/src/schema.js`)

| Leta field | API field | CSV column |
|---|---|---|
| `externalId` | `noticeId` | `NoticeId` |
| `externalUrl` | `https://sam.gov/opp/{noticeId}/view` | same (not `Link`) |
| `title` | `title` | `Title` |
| `summary` | built from type, office, NAICS, set-aside and deadline, plus the first 400 characters of the description | same, from `Description` |
| `kind` | `'bid'` | `'bid'` |
| `postedAt` | `postedDate` | `PostedDate` |
| `expiresAt` | `responseDeadLine` (or `reponseDeadLine`) | `ResponseDeadLine` |
| `location.city/state/zip/country` | `placeOfPerformance.city.name/state.code/zip/country.code` | `PopCity/PopState/PopZip/PopCountry` |
| `identifiers.solicitationNumber` | `solicitationNumber` | `Sol#` |
| `identifiers.naics` | `[naicsCode]` | `[NaicsCode]` |
| `identifiers.psc` | `classificationCode` | `ClassificationCode` |
| `poster.name` / `type` | first segment of `fullParentPathName` / `'agency'` | `Department/Ind.Agency` / `'agency'` |
| `requirements` | set-aside description, e.g. "Total Small Business Set-Aside (FAR 19.5)" | `SetASide` |
| `applyMode` | **`'external_guided'`** (explicit) | same |
| `applySteps` | "Active SAM.gov registration (free)", then "Respond per the notice's instructions" | same |

- Set `applyMode` explicitly. `createJob()` would otherwise default public auto-ingest sources to `external_direct`, but bidding requires an active SAM registration.
- Ignore the `award.*` fields; award notices are excluded.
- Store `pointOfContact[]` only if you show it. It is public data, but limit what you keep.

### Key handling and rotation
- **Storage:** keep the key server-side only (`SAM_API_KEY` in Secret Manager or Functions secrets). Never ship it to the browser.
- **Logging:** redact `api_key=` from logged URLs and error messages, because `description` and `links` URLs echo it.
- **Rotation:**
  - The SAM Terms say to "Update your API key ... every 90 days." Plan for **90-day expiry**.
  - Store `SAM_API_KEY_ISSUED_AT`. Alert at day 75 and again at day 85.
  - Rotating is manual: sign in with Login.gov, open Account Details, regenerate the key, then enter the emailed OTP to reveal it.
  - After rotating, update the secret and redeploy. Verify with a `limit=1` call.
- **On an invalid key:** a 401/403 "An invalid api_key was supplied" on the first call means the key expired. Fail closed and keep CSV ingestion running.
- **Ownership:** the key belongs to one individual account. Don't share it. If that person leaves, issue a new key from another user who holds a role on Leta's entity, or move to a system account.

### Deltas vs current code (`services/aggregator/src/connectors/sam.js`)
- **Auth errors:** the code treats only 401/403 on the first call as a hard failure. Invalid keys actually return an empty-body 404, so add that case.
- **Pagination:** the code assumes a record offset (`offset = page * limit`). The docs say "page index". Verify and add `offsetMode`.
- **Request count:** the code makes one request per NAICS code (5 codes × up to 2 pages with a budget of 8), which cannot cover every code on a 10/day key. Switch to one unfiltered window query with local filtering, and add the CSV path.
- **Links:** the code prefers `n.uiLink`. Always build `https://sam.gov/opp/{noticeId}/view`. The current fixtures happen to use that form.
- **PSC filtering:** PSC filtering (DE01/DG01/...) is missing. Some IT field work is coded 541519/811210 and some only by PSC.
- **Apply mode:** set `applyMode: 'external_guided'` with SAM registration steps.
- **Registry entry:** in `registry.core.js`, `access.feed` is `json`. Consider `csv` with the extract URL as `feedUrl`; `sources.government.json` already uses that.

---

## Lynchburg-area first 30 days (Leta as a business)

**Week 1**
- [ ] **SAM.gov entity registration** (free): Login.gov, then [Register Entity](https://sam.gov/workspace/em/getstarted).
  - Make sure the IRS-matching legal name and address reflect the Lynchburg HQ move. Update with the IRS first if needed.
  - NAICS: 541519 (primary), 541512, 811210, 238210, 541513.
  - Budget 10-15 business days.
- [ ] **eVA supplier registration** (free) at [procure.cgieva.com](https://procure.cgieva.com/page.aspx/en/sup/registration_extranet_manage).
  - Pick NIGP 920-31, 920-37, 920-47, 920-66, 939-21 and 939-72 from the [NIGP lookup](https://logi.cgieva.com/External/rdPage.aspx?rdReport=Public.Reports.Report9004_Data).
  - Upload the signed [COVA Substitute W-9](https://www.doa.virginia.gov/forms/CVG/W9_COVSubstitute.pdf).
- [ ] **Virginia APEX:** [client signup](https://virginiaapex.ecenterdirect.com/signup?reset=1), then request a counseling appointment ([counseling](https://virginiaapex.org/services/counseling/); apex@gmu.edu, (703) 277-7750). Ask for a review of the SAM registration, the SWaM package and the capability statement.

**Week 2**
- [ ] **SWaM (small + micro) application** at [SBSD portal](https://certification-app.sbsd.virginia.gov/boLogin).
  - Gather the [required documents](https://sbsd.virginia.gov/wp-content/uploads/Documents/ImportantFormsSWaM/SWaM-Documents-Required.pdf): returns, 941s, resumes, proof of investment.
  - It takes about 60 business days, so start now. It cuts the eVA fee cap to $500/order.
- [ ] **City of Lynchburg:** submit the [Vendor Registration Form](https://lynchburgva-prod-procurement.app.transform.civicplus.com/forms/48923) and subscribe to [Notify Me](https://www.lynchburgva.gov/list.aspx?Mode=Subscribe) for Bid Postings. This also covers Lynchburg City Schools.
- [ ] **Amherst County:** sign up for Notify Me on [Bid Postings](https://www.amherstcountyva.gov/Bids.aspx).
- [ ] **Campbell County:** send the W-9 Vendor Enrollment and ACH forms to purchasing@campbellcountyva.gov ([Purchasing](https://www.campbellcountyva.gov/267/Purchasing)).
- [ ] **Bedford County:** bookmark [Solicitations](https://www.bedfordcountyva.gov/government/departments-and-offices-e-n/finance/solicitations) and rely on eVA.

**Week 3**
- [ ] **Liberty University:** register in [BuyLU](https://solutions.sciquest.com/apps/Router/SupplierLogin?CustOrg=Liberty) and email a capability intro to suppliermanagement@liberty.edu.
- [ ] **University of Lynchburg:** send the capability statement and W-9 to the Director of Purchasing and Logistics ([staff page](https://www.lynchburg.edu/staff/cynthia-l-ponton/)).
- [ ] **CVCC / VCCS:** review [VCCS solicitations](https://www.ssc.vccs.edu/procurement/vccs-contract-list-and-solicitations/). Watch VBO for CVCC postings over $5K.
- [ ] **Intelligence pull:** use [eVA purchase data](https://data.virginia.gov/api/3/action/package_show?id=eva-procurement-data-2026-virginia), filtered to Lynchburg, Bedford, Campbell and Amherst entities plus NIGP 920/939. That shows who buys IT services today and from which vendors.

**Week 4** (once the SAM registration is active)
- [ ] Generate the **SAM public API key** from an account with a role on Leta's entity. Store it in secrets and set the 75-day rotation reminder.
- [ ] Do the **SPRS CMMC Level 1 self-assessment** if Leta will touch FCI on DoD subcontracts ([SPRS](https://www.sprs.csd.disa.mil/)).
- [ ] **Prime registrations:**
  - [GD ESRP](https://suppliers.gendyn.com/Default.aspx)
  - [Leidos interest form](https://www.leidos.com/suppliers/small-business-relationships)
  - [CACI Supplier Network](https://supplier.caci.com/)
  - [Booz Allen](https://supplier.bah.com/)
  - [Lockheed Marketing Portal](https://podio.com/webforms/8182136/612474)
- [ ] Set up a **SAM saved search** for NAICS 541519/541512/811210/238210 and PSC DE01/DG01 with place of performance VA, and check [SubNet for VA](https://legacy.sba.gov/federal-contracting/contracting-guide/prime-subcontracting/subcontracting-opportunities?state=VA&keyword=) monthly.

**Local buyers to watch**

| Buyer | Phone / contact | Where they post | Notes |
|---|---|---|---|
| City of Lynchburg + LCS | 434-455-3970 | City Bid Postings | |
| Bedford County | 540-586-7729 | County site + eVA | |
| Campbell County | 434-332-9670 | eVA | Fiber/cabling |
| Amherst County + schools | 434-946-9308 | County Bid Postings | |
| CVCC | | eVA | |
| Liberty University | | BuyLU | Private |
| University of Lynchburg | 434.544.8100 | Direct | Private |

---

## Unverified items
- SAM: a live 200 response from `api.sam.gov/opportunities/v2/search` (not tested; no valid key available; invalid keys get an empty 404); whether `offset` is a page index or a record offset; HTTP status when over quota (429 vs 403); whether `X-Api-Key` header auth works; exact mechanics for getting a role-tier key; whether the notarized entity-administrator letter is still required; daily notice volume.
- SAM search-page deep-link query format (`searchUrlTemplate` left null; robots disallows `/search/`).
- Virginia prompt-payment terms (Va. Code 2.2-4352/4354) as applied to specific contracts; exact SWaM micro set-aside thresholds; eVA licence for the 2027 dataset.
- Georgia GA@WORK supplier registration fee (assumed free).
- DC eSourcing's underlying platform (Ariba?), a per-solicitation public deep link, and any DSLBD CBE fee.
- Whether Lynchburg City / LCS and Bedford/Amherst cross-post every solicitation to eVA.
- Montgomery County MD dataset licence (empty licence field).
- CMMC Phase II suspension details (dodcio/business.defense.gov block automated fetches; facts via search excerpts), and status after October 2026.
- Lockheed WOSB/VOSB SBA-certification requirement from Feb 1, 2026 (from search excerpt); Exostar fees for suppliers.
