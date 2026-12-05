# Leta monetization

How leta.repair makes money, what is already built into the platform, and what to switch on next.
Prices are starting points to test, not commitments. Last reviewed 2026-12-04.

> Leta has two businesses that feed each other:
> 1. **On-demand IT service delivery** (the original Leta): clients pay Leta for a job, and Leta dispatches a vetted 1099 technician. This is the margin engine.
> 2. **The aggregator** (new): one feed of IT field work from public sources, a Launchpad for closed platforms, and Leta's own job posts. It attracts technicians and clients cheaply, and every one of them is a future dispatch tech or a future dispatch customer.

## Revenue streams

| # | Stream | Who pays | Price (launch) | Status in code | Doc |
| --- | --- | --- | --- | --- | --- |
| 1 | **Managed dispatch take rate** | Clients | 20–30% margin per ticket | Existing mobile app + `createPaymentIntent` | [03](03-managed-dispatch.md) |
| 2 | **Leta Managed SLA retainer** | Multi-site clients | from $299/mo | Sales-led (invoice) | [03](03-managed-dispatch.md) |
| 3 | **Tech Pro** subscription | Technicians | $12/mo or $99/yr | ✅ Plans, checkout, webhook, entitlements, feature gates | [01](01-technician-pro.md) |
| 4 | **Leta Verified** badge | Technicians | $39 one-time review | ✅ Checkout → vetting queue in staff console | [05](05-leta-verified.md) |
| 5 | **Job Boost** | Clients | $29 per job / 14 days live | ✅ Checkout → featured flag (days count only while the job is live) → housekeeping expiry | [02](02-client-posting.md) |
| 6 | **Business** plan | Clients | $79/mo | ✅ Unlimited active jobs, 500-row imports | [02](02-client-posting.md) |
| 7 | **Government Bid Desk** | Small IT firms (incl. techs with an LLC) | $49/mo | ✅ Plan, SAM.gov feed, 25 saved searches; curation is a staff workflow. Alerts don't reach Bid Desk yet (the aggregator alert job only sends to `plan == 'pro'`) | [04](04-government-bid-desk.md) |
| 8 | **Partner referrals & affiliates** | Partners | per signup / per sale | 📄 Plan only (needs partner agreements) | [06](06-partnerships-and-affiliates.md) |
| 9 | **Enterprise data & white label** | MSPs, staffing firms | from $500/mo | 📄 Plan only | [07](07-enterprise-and-data.md) |
| 10 | **Training & certification** | Technicians | affiliate / course fees | 📄 Plan only | [08](08-training-and-certification.md) |
| 11 | **Instant pay** | Technicians | 1.5–2% per payout | 📄 Plan only (compliance review first) | [09](09-instant-pay.md) |

Unit economics, Stripe fees and break-even math: [unit-economics.md](unit-economics.md).

## Where it lives in the code

| Piece | File |
| --- | --- |
| Plans, prices, feature gates, free limits | [`packages/core/src/pricing.js`](../packages/core/src/pricing.js) |
| Checkout, billing portal, webhook → `entitlements/{uid}` | [`functions/lib/platform/handlers.js`](../functions/lib/platform/handlers.js) |
| Entitlement math (which plan wins, add-ons, expiry) | [`functions/lib/platform/logic.js`](../functions/lib/platform/logic.js) `computeEntitlements` |
| Limits enforced server-side (active jobs, import batch size) | `clientSaveJobs`, `clientJobAction` |
| Limits enforced in the UI (tracker items, saved searches) | `website/assets/js/stores.js`, portal pages |
| Pricing page | `website/pricing.html` |
| Billing tabs | `website/app/tech/#billing`, `website/app/client/#billing`, staff console → Billing |
| Tests | `functions/test/logic.test.js`, `tests/emulator/handlers.test.js` |

## Turning payments on (checklist)

1. Stripe Dashboard → **Product catalog**: create one product + price per plan in `pricing.js` (monthly/yearly recurring prices for subscriptions, one-time for Boost and Verified).
2. Put the Price IDs and keys in `functions/.env` (see `functions/.env.example`): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_TECH_PRO_MONTHLY`, `STRIPE_PRICE_TECH_PRO_YEARLY`, `STRIPE_PRICE_CLIENT_BOOST`, `STRIPE_PRICE_CLIENT_BUSINESS_MONTHLY`, `STRIPE_PRICE_BID_DESK_MONTHLY`, `STRIPE_PRICE_VERIFIED_BADGE`. The four **subscription** price IDs must all be set in production, not only to sell the plan: the webhook works out a subscription's plan from its current price ID (never from checkout metadata), and a subscription billed at a price that isn't in these variables loses its plan on its next event. If you rotate a price, move existing subscribers to the new price in Stripe before replacing the ID.
3. Stripe → **Webhooks** → endpoint `https://us-east1-leta-e7d8d.cloudfunctions.net/stripeWebhook`, events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created|updated|deleted`, `payment_intent.succeeded`. (Each `customer.subscription.*` event re-reads the subscription from Stripe, one extra API call per event.)
4. Stripe → **Billing → Customer portal**: enable cancel and update payment method. If you enable **switch plan**, list only prices that are in the `STRIPE_PRICE_*` variables above — e.g. Tech Pro monthly ↔ yearly. Entitlements follow the new price in both directions (an upgrade grants the new plan, a downgrade removes the old one), but a switch to any price Leta doesn't map ends the customer's plan. Don't offer cross-audience switches (e.g. Tech Pro ↔ Business) unless that's intended.
5. Deploy functions. Until a price ID is set, the UI shows "Payments are coming soon" for that plan (callable returns `failed-precondition`).
6. Test in Stripe test mode with card `4242 4242 4242 4242`, then switch keys to live.

## Guardrails (non-negotiable)

- **Never charge technicians to see or apply to external jobs.** The aggregated feed, guided apply and Launchpad stay free. Pro sells convenience (alerts, unlimited tracker, calculator history), not access.
- **No pay-to-win on Leta jobs.** Boost changes placement, not who gets hired. Applicants are shown to clients in submission order with Verified/Pro labels clearly explained.
- **Disclose affiliate links** (FTC 16 CFR Part 255): label "Leta may earn a referral fee" next to every partner link.
- **Never sell personal data.** Market reports use aggregated, anonymized job data only.
- **Respect source terms.** No scraping or auto-applying on login-walled platforms; see [`docs/platform/aggregation-policy.md`](../docs/platform/aggregation-policy.md).
- **Taxes:** Stripe Tax is not enabled. Confirm with a Virginia CPA whether SaaS subscriptions are taxable for your customers' states before scaling (Virginia generally doesn't tax SaaS, but other states do).

## Roadmap

| Phase | When | What |
| --- | --- | --- |
| 0 | Now | Free aggregator + Launchpad + calculator to build the audience in Virginia (Lynchburg, Roanoke, Charlottesville, Richmond), then MD/DC/GA |
| 1 | First 500 techs | Turn on Tech Pro, Leta Verified, Boost; sign the first 2–3 referral partners |
| 2 | First 50 clients | Business plan, SLA retainers for multi-site clients, dispatch margin as the main revenue |
| 3 | First federal sub award | Bid Desk, SAM.gov/eVA curation, teaming with primes |
| 4 | Data scale | Market-rate reports, white-label feed for MSPs and staffing firms |

## Metrics to watch (staff console → Overview / Billing)

Weekly active techs · Launchpad completions · applications per Leta job · client job fill rate · Pro conversion (target 3–5% of active techs) · churn · dispatch gross margin · refund/dispute rate.
