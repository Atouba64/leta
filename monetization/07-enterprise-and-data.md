# 07 — Enterprise: API, white label, market data

Once the feed and network have volume, sell access to businesses (never personal data).

## Products

| Product | Buyer | Price idea | What it is |
| --- | --- | --- | --- |
| **Jobs feed API** | MSPs, staffing firms, workforce boards | from $500/month | Read API over Leta-hosted jobs + aggregated *public* listings where the source licence allows redistribution (ATS boards, SAM.gov; not Adzuna/Jooble without their consent) |
| **White-label job board** | Community colleges, workforce boards (e.g. Central Virginia), trade schools | $200–$1,000/month | Leta's board on their domain with their branding, filtered to their region |
| **Talent pool for clients** | Multi-site clients, MSPs | Business plan add-on | Private pools of Verified techs they've worked with, re-invite in one click |
| **Market-rate reports** | MSPs, techs, investors | $99 report / free summary | Aggregated pay rates by skill and metro (Lynchburg, Roanoke, Richmond, DC metro…), computed from the jobs collection |

## Data rules

- Aggregate only (minimum 10 jobs per cell); never expose individual techs, clients or confidential work-order terms.
- Respect each source's redistribution terms (see `access.tosNotes` in the registry); default to excluding third-party listings from paid APIs.
- Pasted tickets in the calculator are never collected — they stay on the device unless the tech saves them to their own tracker.

## Build notes

- The aggregator service (`services/aggregator`) already exposes an HTTP API; add an API-key scope, rate limiting and a `/v1/jobs` endpoint filtered to licensable sources.
- Reports: a scheduled job writing `stats/market/{metro}` from `jobs` (pay parsed by `core/pay.js`).
