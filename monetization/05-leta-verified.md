# 05 — Leta Verified

**Price:** $39 one-time review (`verified_badge`), renewable yearly. **Buyer:** technicians.

## What's checked

1. Identity (government ID match) and W-9/EIN on file.
2. Certificate of insurance: $1M/$2M general liability (the marketplace norm) — upload + expiry date.
3. Certifications claimed (CompTIA A+/Network+/Security+, BICSI, Cisco, low-voltage license) — verification links or copies.
4. Background check: the tech orders their own (Checkr/Sterling-type) and shares the report, or Leta passes through the cost later.
5. Two references from completed jobs.

## Flow (built)

1. Tech buys in the portal → Stripe Checkout (`createCheckoutSession({ planId: 'verified_badge' })`).
2. Webhook → `entitlements/{uid}.verifiedReview = { status: 'paid' }` and `users/{uid}.vetting = { status: 'requested' }` + an in-app notification.
3. Staff with `techs.vet` (Tech Success title) review in the staff console and set `users/{uid}.verified = true` (Firestore rules let only `techs.vet` staff write `verified`/`vetting`). The badge lives only on `users/{uid}.verified` — there is no `entitlements.verified`. Reviewer notes go to staff-only `staff_notes/{uid}.vettingNotes`; the tech can read `users/{uid}`, so the rules reject a `notes` key inside `vetting`.
4. Applications carry `techVerified`; clients see a ✓ badge; Leta dispatch prefers Verified techs.

## Why techs pay

- Clients filter for it, and it moves techs up Leta's dispatch list (real paid work).
- One verified profile reused across platforms (the Launchpad pre-fills which documents each platform asks for).

## Rules

- The fee pays for the **review**, not a guaranteed pass. Refund if Leta can't complete the review within 10 business days.
- Re-verify COI on expiry; the badge auto-hides when the COI expires (planned housekeeping job).
- Store documents in Firebase Storage under `users/{uid}/vetting/` with owner + `techs.vet` access only; delete after the review unless the tech opts in.
