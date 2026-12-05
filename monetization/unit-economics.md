# Unit economics

Fees from Stripe's US pricing page as checked on 2026-12-04 (see [`docs/research/infrastructure-costs-2026-12.md`](../docs/research/infrastructure-costs-2026-12.md) §6):
cards **2.9% + $0.30**; Stripe Billing (subscriptions) **+0.7%** of billing volume; ACH **0.8%, $5 cap**; Connect payouts ("you handle pricing") **$2 per monthly active account + 0.25% + $0.25 per payout**; Instant Payouts **1.5%, min $0.50**.

## Net per sale

| Product | Price | Card fee | Billing fee | **Net to Leta** | Net margin |
| --- | --- | --- | --- | --- | --- |
| Tech Pro monthly | $12.00 | $0.65 | $0.08 | **$11.27** | 93.9% |
| Tech Pro yearly | $99.00 | $3.17 | $0.69 | **$95.14** ($7.93/mo) | 96.1% |
| Leta Verified | $39.00 | $1.43 | — | $37.57 − ~$8.33 review time* = **$29.24** | 75.0% |
| Job Boost | $29.00 | $1.14 | — | **$27.86** | 96.1% |
| Business | $79.00 | $2.59 | $0.55 | **$75.86** | 96.0% |
| Bid Desk | $49.00 | $1.72 | $0.34 | **$46.94** | 95.8% |
| Dispatch ticket (card) | $249.00 | $7.52 | — | $249 − $185 tech − $7.52 − $0.71 payout = **$55.77** | 22.4% |
| Dispatch ticket (ACH) | $249.00 | $1.99 | — | **$61.30** | 24.6% |

\* 20 minutes of staff time at $25/hr. Background-check costs are paid by the tech in the current design.

## Illustrative month 12 (Virginia + DC/MD, not a forecast)

| Line | Assumption | Monthly net |
| --- | --- | --- |
| Tech Pro | 1,500 monthly active techs × 4% = 60 subs (70% monthly / 30% yearly) | $616 |
| Leta Verified | 10 reviews | $292 |
| Boosts | 40 per month | $1,114 |
| Business | 8 clients | $607 |
| Bid Desk | 10 firms | $469 |
| Managed dispatch | 60 tickets × $249 avg, card, 20 active payout accounts ($40) | $3,306 |
| **Total** | | **≈ $6,405** |

Dispatch is about half the money even in this small scenario, so the aggregator's job is to **fill the dispatch network and client pipeline**, not to maximize subscriptions.

## Costs

| Cost | Monthly | Notes |
| --- | --- | --- |
| Hosting, functions, Firestore, aggregator | **$0** expected, under $5 worst case | Recommended stack in the infra research (Cloud Run + Firestore free tiers; static site off Netlify's credit plan) |
| Domain (leta.repair) | ~$2–4 | Annual renewal ÷ 12 (unverified; check your registrar) |
| Stripe | in the table above | No monthly fee on pay-as-you-go |
| Adzuna commercial licence | quote needed | Only if you enable the Adzuna connector beyond its 14-day trial |
| Business insurance (GL + hired/non-owned auto) | quote needed | Required before scaling dispatch |
| Email (Resend free tier) | $0 up to 3,000/month | Only if email notifications are turned on |

## Sensitivities

- **Dispatch margin** is the lever: every +1 point on a $249 ticket ≈ +$2.49; pushing B2B clients to ACH adds ~$5.50 per ticket.
- **Pro conversion**: each +1% of 1,500 MAU ≈ +$154/month.
- **Instant pay at 1%** (the old plan) would lose ~0.5% of every instant payout. Price it at 1.75% (see [09](09-instant-pay.md)).
