# 09 — Instant pay (later, with care)

The business plan proposed a **1% "Leta Instant Payout"** fee. Fix the price before launch:

- Stripe Instant Payouts cost **1.5% (minimum $0.50)** on Stripe's current pricing page, so a 1% fee **loses money on every instant payout**. Marketplace comparisons: WorkMarket FastFunds 2.5%, Cloudwork|PRO ExpressPay 3.9%, TechLink ExpressPay 6%.
- Recommended: **1.75% (min $0.75)** — still the cheapest in the category, small positive margin.

## Only for Leta-dispatched work

Instant pay applies to money Leta owes the tech for managed dispatch (see [03](03-managed-dispatch.md)), after the client has paid or the ticket is approved. It is **not** an advance against pay from other platforms.

## Compliance before launch

- Paying out before the client pays is credit risk; cap per-tech exposure and only after N successful tickets.
- Earned-wage-access and money-transmission rules vary by state; using Stripe Connect payouts (Stripe is the licensed party) avoids most of it. Get counsel to confirm the structure for Virginia, Maryland, DC and Georgia.
- Show the fee and the arrival time before the tech confirms.
