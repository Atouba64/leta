# 03 — Managed dispatch (the margin engine)

Leta's original business, unchanged: a client asks Leta for IT work, Leta quotes, dispatches a vetted 1099 tech from its network, supervises (Leta Live remote escalation), and invoices. The aggregator exists largely to grow this network and pipeline.

## Pricing

| Item | Price | Leta keeps |
| --- | --- | --- |
| Per-ticket (T&M or flat) | Quote = tech rate ÷ (1 − margin) | **20–30%** gross margin |
| Leta Managed SLA retainer | from **$299/month** per client (multi-site) | Retainer + discounted per-ticket margin |
| Expert Assist (remote specialist guides the onsite tech) | +$45–$95 per session | split with the remote tech |
| Rush / after-hours | +25–50% | same margin % on a bigger ticket |

*(The business plan called the retainer "Leta Pro"; it's renamed **Leta Managed** to avoid confusion with the technician Pro subscription.)*

## Example ticket (Lynchburg, VA)

- Client: 4-hour POS refresh at 2 stores. Tech rate $40/hr + 1 trip charge $25 → **$185** to the tech.
- Price at 25% margin: $185 ÷ 0.75 = **$246.67**, quoted at $249.
- Stripe card fee: 2.9% + $0.30 = $7.52; Connect payout fee: 0.25% × $185 + $0.25 = $0.71 → Leta net **$55.77** (22.4%), plus $2/month per active payout account (same assumptions as [unit-economics.md](unit-economics.md)).
- ACH (0.8%, $5 cap) instead of card → fee $1.99 (+ the same $0.71 payout fee) → net **$61.30** (24.6%). Push invoices to ACH for B2B.

## How the aggregator feeds dispatch

- Every technician who joins for the feed/Launchpad is a candidate for Leta dispatch. Launchpad progress and Leta Verified status show their readiness (COI, background check, tools).
- Client job posts that go unfilled get a "Let Leta handle it" offer (managed dispatch at a quote).
- Government Bid Desk ([04](04-government-bid-desk.md)) wins become dispatch work for the network.
- Subcontracting: pitch Leta (the company) to Kinettix, Barrister, ServiceChannel providers and federal primes as the **Central/Southwest Virginia regional partner**, then dispatch to the network.

## Requirements before scaling

- Commercial general liability ($1M/$2M) + hired/non-owned auto; techs carry their own COI (mirrors marketplace norms).
- Independent-contractor classification checklist (no control over *how* the work is done, techs set availability, own tools).
- Stripe Connect for tech payouts ("you handle pricing": $2 per monthly active account + 0.25% + $0.25 per payout) — budget it in the margin.
