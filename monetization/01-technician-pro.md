# 01 — Tech Pro subscription

**Price:** $12/month or $99/year (31% off). **Plan ids:** `tech_pro_monthly`, `tech_pro_yearly` → grants `pro`.

## What's free forever

- The full job feed (aggregated + Leta jobs), filters, deep links and guided apply.
- The Launchpad for every closed platform (Field Nation, WorkMarket, FieldEngineer…).
- The Paste-a-Ticket profitability calculator.
- Applying to Leta-hosted jobs.
- Tracker up to **10** items, **1** saved search (no alerts — alerts are a Pro feature).

## What Pro adds

| Feature | Gate (`pricing.js`) | Why a tech pays |
| --- | --- | --- |
| Unlimited tracker (all platforms in one pipeline) | `tracker.unlimited` | Techs juggle 3–6 platforms; one board is the habit |
| Up to 25 saved searches, with alerts when new matches are found (checked after each aggregator ingest run, several times a day — not instant) | `alerts.instant`, `limitFor('savedSearches') = 25` | Be first on good gigs near Lynchburg/Roanoke |
| Calculator history + exports for taxes | `calculator.history` | Mileage and net-pay records for Schedule C |
| Priority for Leta dispatch offers | `dispatch.priority` | Real money: first look at Leta's own paid tickets |
| "Pro" label on applications | shown on `applications.techPro` | Signals a serious, active tech |

## Why $12

- Field Nation Pro costs techs **3.9% of every work order** on top of the 10% fee. On $2,000/month of work that's $78/month; Leta Pro is a flat $12 across *all* platforms.
- Under the price of one tank of gas; recovered by one better-negotiated ticket (the calculator's counter-offer usually adds $10–$40).

## Conversion plan

- In-product prompts at real limits only: 11th tracker item, 2nd saved search, "save calculation".
- 14-day free trial on the yearly plan (Stripe `trial_period_days`) once there are 300+ weekly active techs.
- Founding-member coupon (Stripe promotion code) for the first 100 Virginia techs: $69/yr for life.

## Target

3–5% of monthly active techs. 1,000 MAU × 4% × ~$10 average = **~$400 MRR**: small alone. Pro mainly funds alerts and keeps power users engaged; dispatch is the real revenue (see [03](03-managed-dispatch.md)).

## Implementation notes

- Checkout: `createCheckoutSession({ planId: 'tech_pro_monthly' })` → Stripe Checkout → webhook → `entitlements/{uid}.plan = 'pro'`.
- Cancel / switch monthly ↔ yearly: `createBillingPortalSession()`. The webhook takes the plan from the subscription's current price ID, so a portal switch is reflected in `entitlements/{uid}`; only offer switches between prices listed in the `STRIPE_PRICE_*` env (see [README](README.md#turning-payments-on-checklist) step 4).
- `past_due` subscriptions keep their plan in the doc but `activePlans()` treats them as inactive, so features turn off until payment succeeds. This holds for the primary plan and for a second subscription stored as an add-on (e.g. Pro alongside Bid Desk): `activePlans()` checks that add-on's status in `entitlements.subscriptions`.
