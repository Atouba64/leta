# 02 — Client posting: free, Boost, Business

Clients (MSPs, retailers, clinics, property managers, small offices) post IT field jobs on Leta or **import** them from other platforms (paste, CSV, JSON, public URL), and hire from Leta applicants.

## Tiers

| | Post free | Boost | Business |
| --- | --- | --- | --- |
| Price | $0 | **$29 per job** (14 days) | **$79/month** |
| Active jobs | 1 | — | Unlimited (`jobs.unlimitedActive`) |
| Import rows per batch | 25 | — | 500 (`jobs.bulkImport`) |
| Placement | Normal, newest first | **Featured at the top** of matching searches + "Featured" label | Normal (add Boosts as needed) |
| Team seats | 1 | — | Planned (`jobs.teamSeats`) |
| Moderation | Staff review before going live | — | Same; trusted clients can be auto-approved |

## Why clients pay

- **Free comparison:** Indeed Sponsored Jobs are pay-per-click, often $5+ per click for technical roles, and the applicants aren't field-service specialists. Leta's feed is only IT field techs.
- **Business** is for the client who already posts on Field Nation/WorkMarket: import the whole backlog in one CSV and hire Leta-network techs without platform fees on top of the tech's rate.

## Boost mechanics (built)

1. Client clicks **Boost** on a live or in-review job → `createCheckoutSession({ planId: 'client_boost', jobId })` (server checks ownership).
2. Stripe webhook `checkout.session.completed` → `jobs/{id}.featured = true`, `featuredUntil = now + 14d`, and an add-on in `entitlements/{uid}.addOns`.
3. `sortJobs()` (core) puts featured jobs first in every sort.
4. `platformHousekeeping` (daily) un-features expired boosts.

## Upsell moments

- 2nd active job → "Business gives unlimited jobs" (server returns the message; UI shows the upgrade).
- Import >25 rows → Business.
- Job with <3 applicants after 3 days → suggest Boost (planned notification).

## Next

- Paid "Hire through Leta" option on any posted job: client pays Leta, Leta pays the tech → converts a posting into a managed dispatch with margin (see [03](03-managed-dispatch.md)).
