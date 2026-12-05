# 02 — Client posting: free, Boost, Business

Clients (MSPs, retailers, clinics, property managers, small offices) post IT field jobs on Leta or **import** them from other platforms (paste, CSV, JSON, public URL), and hire from Leta applicants.

## Tiers

| | Post free | Boost | Business |
| --- | --- | --- | --- |
| Price | $0 | **$29 per job** (14 days live) | **$79/month** |
| Active jobs | 1 | — | Unlimited (`jobs.unlimitedActive`) |
| Import rows per batch | 25 | — | 500 (`jobs.bulkImport`) |
| Placement | Normal, newest first | **Featured at the top** of matching searches + "Featured" label | Normal (add Boosts as needed) |
| Team seats | 1 | — | Planned (`jobs.teamSeats`) |
| Moderation | Staff review before going live | — | Same (staff review). Per-client auto-approve for trusted clients: Planned. Today `AUTO_APPROVE_CLIENT_JOBS` is a global switch that skips review for every client on every plan |

## Why clients pay

- **Free comparison:** Indeed Sponsored Jobs are pay-per-click, often $5+ per click for technical roles, and the applicants aren't field-service specialists. Leta's feed is only IT field techs.
- **Business** is for the client who already posts on Field Nation/WorkMarket: import the whole backlog in one CSV and hire Leta-network techs without platform fees on top of the tech's rate.

## Boost mechanics (built)

1. Client clicks **Boost** on a live or in-review job → `createCheckoutSession({ planId: 'client_boost', jobId })` (server checks ownership and that the job is `open` or `pending_review`).
2. Stripe webhook `checkout.session.completed` (recorded once per Checkout session):
   - job **live** (`open`) → `jobs/{id}.featured = true`, `featuredUntil = max(now, current featuredUntil) + 14d` (a second boost extends a running one), and an add-on `{ plan: 'boost', until, jobId, sessionId }` in `entitlements/{uid}.addOns`;
   - job **not live** (in review, rejected, closed…) → the 14 days are parked as `jobs/{id}.boostPendingDays` and the add-on is stored as `{ until: null, pending: true }`. They start when the job goes `open` (staff approve, or publish/reopen/save with auto-approve).
3. **The paid days only count while the job is live.** If a boosted job leaves `open` (edited back into review or to a draft, closed by the client, rejected or closed by staff, expired by housekeeping), the remaining time is parked again in `boostPendingDays` (can be fractional, e.g. 9.5 days) and resumes in full when the job is live again. Reject/close keeps the credit; a draft with parked days can't be deleted. Details: [data-model.md → Boosts](../docs/platform/data-model.md#boosts).
4. `sortJobs()` (core) puts featured jobs first in every sort.
5. `platformHousekeeping` (daily) un-features expired boosts.

## Upsell moments

- 2nd active job → "Business gives unlimited jobs" (server returns the message; UI shows the upgrade).
- Import >25 rows → Business.
- Job with <3 applicants after 3 days → suggest Boost (planned notification).

## Next

- Paid "Hire through Leta" option on any posted job: client pays Leta, Leta pays the tech → converts a posting into a managed dispatch with margin (see [03](03-managed-dispatch.md)).
