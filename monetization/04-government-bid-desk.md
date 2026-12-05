# 04 — Government Bid Desk

**Price:** $49/month (`bid_desk_monthly` → grants `bid_desk`). **Buyer:** small IT/low-voltage firms and technicians with an LLC who want public-sector work in VA, MD, DC and GA.

## The problem

Opportunities are scattered: SAM.gov (federal), eVA (Virginia), eMMA (Maryland), DC's OCP portal, Georgia Procurement Registry and GA@WORK (which replaced Team Georgia Marketplace on 2026-07-01), dozens of city and county portals, plus prime-contractor supplier portals (GDIT, Leidos, Booz Allen, CACI, Lockheed Martin). Registration alone (UEI, CAGE, eVA vendor, SWaM certification) stops most small firms. Virginia SWaM is free but takes about 60 business days, and it cuts eVA's 1% transaction-fee cap from $1,500 to $500 per order.

## What the subscription gives

| Included | Built today | Next |
| --- | --- | --- |
| Curated bid feed: IT field/low-voltage NAICS (541512, 541513, 541519, 811210, 238210) from SAM.gov | SAM.gov connector in the aggregator; feed filtered by `group=government` | State feeds as research confirms terms (DC OCP and Montgomery County MD are `auto_ingest` in the registry but have no connector yet) |
| One-click searches for deep-link state portals (eVA, eMMA, Georgia GPR) | Deep-link search chips on /jobs.html | — |
| Up to 25 saved searches | `limitFor(…, 'savedSearches')` | — |
| Alerts for matching bids (checked each ingest run, several times a day — not instant) | `alerts.instant` + `bids.curatedAlerts` gates exist, but as of 2026-12-04 the aggregator alert job only sends to `plan == 'pro'`, so Bid Desk subscribers get none yet | Fix the alert gate, then add alerts to the public copy; email digests |
| Registration Launchpads (SAM.gov, eVA, eMMA, DC, GA, APEX Accelerators, SBA SubNet) | Launchpad entries in the registry | Progress reminders before registrations expire (SAM renews yearly) |
| "Sources sought" + subcontracting opportunities from primes | Deep links to SBA SubNet, prime portals | Teaming board |
| Monthly bid-prep office hours | — | Staff workflow |

Public copy (pricing.html, government.html, index.html) promises only what is built today: curated SAM.gov opportunities, deep-link searches and saved searches. It does not offer a per-opportunity bid/no-bid checklist, APEX prep notes or alerts until those exist; if a staff-delivered extra is added, describe it as a human service with no turnaround guarantee.

## Why it sells

- Comparable services (GovSpend, BidNet Direct paid tiers, GovWin) cost hundreds to thousands per year and target bigger firms.
- APEX Accelerators give free counselling; Leta complements them with daily IT-specific curation and a Launchpad, not legal advice.

## Add-ons (later)

- Bid writing support: flat $250–$750 per response (contracted writer, Leta margin 30%).
- Teaming: Leta subs out fieldwork on prime awards to network techs (see [03](03-managed-dispatch.md)).

## Compliance

- Data comes from official APIs/feeds (SAM.gov Opportunities API with a key, the SAM.gov nightly public CSV, Open Data DC, Montgomery County MD open data) or deep links. eVA's bid board and Maryland eMMA forbid crawlers, so they are deep links only. No scraping of login-walled supplier portals.
- Lockheed Martin still requires at least a CMMC Level 1 self-assessment in SPRS from active suppliers (CMMC Phase II was suspended on 2026-07-13). DC's CBE certification needs a DC principal office, so it doesn't apply to Leta today.
- Don't claim certification or guaranteed awards. Label everything "information service".
