# Leta data model & backend API

Firestore project `leta-e7d8d` (database `(default)`), Cloud Functions v2 in `us-east1`.
The **normalized Job** shape is defined in code — [`packages/core/src/schema.js`](../../packages/core/src/schema.js) — and is the contract for every collection that stores jobs.
Access rules: [`firestore.rules`](../../firestore.rules) and [`storage.rules`](../../storage.rules), tested in [`tests/emulator`](../../tests/emulator).

## Identity & roles

| Who | `users/{uid}.role` | Auth custom claims | How it's assigned |
| --- | --- | --- | --- |
| Technician | `field_tech` | `{ role: 'field_tech' }` | Self-serve signup |
| Client (business or person hiring) | `customer` | `{ role: 'customer' }` | Self-serve signup |
| Partner dispatcher (mobile app) | `partner_dispatcher` | `{ role, tenantId: 'partner_<uid>' }` | Self-serve (app) |
| Remote tech (mobile app) | `remote_tech` | `{ role: 'remote_tech' }` | Self-serve (app) |
| **Leta staff** | `staff` | `{ role: 'staff', staffTitle, perms: [...] }` | **Only** via `staffInvite` (or the bootstrap script for the first founder) |

- Staff permissions are derived from the **title** the account was created with — see [`packages/core/src/rbac.js`](../../packages/core/src/rbac.js) (`STAFF_TITLES`, `PERMISSIONS`, `CONSOLE_MODULES`).
- Users can never write these protected fields on their own user doc (Firestore rules `protectedUserFields()`): `role`, `tenantId`, `perms`, `staffTitle`, `plan`, `verified`, `entitlements`, `rating`, `vetting`, `stripeCustomerId`, `accountStatus`, `flags`, `accountNotes`. A new user doc may not contain any of them except `role` (self-serve roles only), `tenantId` (exactly `partner_<uid>` for a partner dispatcher, otherwise absent/null) and `rating` (5 or absent).
- Legacy roles `admin` / `employee` / `support` are **not trusted** any more (the old `onboardEmployee` callable and user-doc rules let anyone self-assign them). `syncUserRoleClaims` clears their claims. The first founder is created with `scripts/staff/bootstrap-founder.mjs`; everyone else is invited from the staff console.
- Staff accounts are **separate** from client/technician accounts: `staffInvite` refuses an email that already has a customer or technician profile (optional `STAFF_EMAIL_DOMAINS` restricts invites to company domains). See [`staffInvite`](#callable-cloud-functions-httpscallablegetfunctionsapp-us-east1-name) for existing-account handling.
- Deactivated staff get `{ role: 'staff_inactive' }` claims and their refresh tokens are revoked; rules also require an active `staff/{uid}` record for every staff permission, so access ends immediately.
- **Partner tenants fail closed.** Partner access to tickets, live sessions, signals and ticket media, and partner ticket creation, require a **non-empty** `partnerId` equal to the caller's tenant (`users/{uid}.tenantId` in Firestore rules; the `tenantId` claim in Storage rules and `joinTicketChannelCall`). A `partner_dispatcher` whose user doc has `tenantId` null, `''` or missing gets no ticket, session or media access at all. `role` and `tenantId` are owner-protected, so such a doc can only be repaired with the Admin SDK (set `tenantId: 'partner_<uid>'`). Normal signups are unaffected.
- After signup, the client must call `user.getIdToken(true)` once claims are synced (poll `getIdTokenResult()` for up to ~10 s).

## Collections

| Path | Purpose | Client read | Client write |
| --- | --- | --- | --- |
| `users/{uid}` | Profile — see [users fields](#usersuid-fields) | owner; staff with `clients.manage`, `techs.vet`, `support.handle` or `dispatch.manage` | owner create (self-serve roles only); owner update (not protected fields); `techs.vet`: `verified`, `vetting`; `clients.manage`: `accountStatus` (+ delete-only of legacy `accountNotes`/`flags`); `staff.manage`: delete |
| `users/{uid}/savedJobs/{jobId}` | `{ jobId, title, sourceName, savedAt }` | owner | owner |
| `users/{uid}/tracker/{id}` | Tech's private application tracker across all platforms: `{ jobId?, title, sourceId, sourceName, url?, status: 'interested'\|'registering'\|'applied'\|'interviewing'\|'won'\|'lost'\|'withdrawn', notes, calc?: {calculator result}, followUpAt?, createdAt, updatedAt }` | owner | owner (free plan: 10 items — enforced in UI; Pro unlimited) |
| `users/{uid}/launchpad/{sourceId}` | Onboarding progress per platform: `{ sourceId, stepsDone: [index], status: 'not_started'\|'in_progress'\|'approved'\|'blocked', notes, updatedAt }` | owner | owner |
| `users/{uid}/alerts/{id}` | Saved search: `{ name, query: <filters.js query>, active, channel: 'in_app'\|'email', createdAt }` | owner | owner |
| `users/{uid}/notifications/{id}` | `{ type, title, body, jobId?, url?, read, createdAt }` | owner | owner may set `read`/`readAt` only, or delete (server creates) |
| `staff_notes/{uid}` | Staff-only notes about a user, **never readable by the subject**: `{ accountNotes ≤ 4000, flags[] ≤ 20, vettingNotes ≤ 2000, updatedAt, updatedBy }` | staff with `clients.manage`, `techs.vet`, `support.handle` or `dispatch.manage` | `clients.manage`: `accountNotes`, `flags`; `techs.vet`: `vettingNotes`. `updatedBy` must be the writer and `updatedAt` a timestamp; no delete |
| `jobs/{jobId}` | Normalized jobs (aggregated + Leta + client-posted). Extra fields: `clientId` (client posts), `createdBy` (staff posts), `applicantCount`, `ingest{}`, `moderation{ by, at, action, reason }`, `import{}`, `submittedAt`, `closedReason` (`'expired'` from housekeeping; reset to null when the job goes active again), `featured`, `featuredUntil`, `boostPendingDays` (see [Boosts](#boosts)) | public when `status=='open' && visibility=='public'`; owner (`clientId`) any status; staff (`jobs.moderate`/`jobs.publish`/`dispatch.manage`) | **none** — via callables |
| `applications/{id}` | `{ jobId, jobTitle, techId, techName, techSkills[], techState, techCity, techCertifications[], techVerified, techPro, clientId, note, rate, availability, status: 'submitted'\|'shortlisted'\|'hired'\|'declined'\|'withdrawn', history[], createdAt, updatedAt }` — the `tech*` fields are a snapshot of the tech's profile taken by `applyToJob` (clients can't read `users/{uid}`) | tech (own), client (`clientId`), staff `applications.manage` | **none** — via callables |
| `entitlements/{uid}` | See [entitlements](#entitlementsuid) | owner, staff `billing.view` | none (Stripe webhook / callables) |
| `support_tickets/{id}` | `{ requesterId, requesterRole, requesterEmail, subject, body, category: 'account'\|'billing'\|'job'\|'technical'\|'compliance'\|'other', jobId?, status: 'open'\|'pending'\|'resolved', priority: 'low'\|'normal'\|'high', assigneeId?, assigneeName?, createdAt, updatedAt }` | requester; staff `support.handle`; `compliance.review` for `category == 'compliance'` | requester create (status `open`, priority `low`/`normal`); requester may set `status` to `open`/`resolved`; `support.handle`: `status`, `priority`, `assigneeId`, `assigneeName` (and may only **delete** the legacy `internalNotes`) |
| `support_tickets/{id}/internal/{docId}` | Staff-only internal notes (the console uses docId `notes`): `{ text ≤ 4000, updatedAt, updatedBy }` — **never readable by the requester** | `support.handle`; `compliance.review` on compliance tickets | same; `updatedBy` must be the writer; no delete |
| `support_tickets/{id}/messages/{mid}` | `{ senderId, senderRole: 'requester'\|'staff', body, createdAt }` | requester, staff `support.handle` | requester or `support.handle` staff create (`senderId == uid`); no edits |
| `staff/{uid}` | `{ uid, email, name, title, active, invitedBy, createdAt, updatedAt, updatedBy? }` | any active staff | none (callables) |
| `audit_log/{id}` | `{ actorId, actorTitle, action, target, details, at }` — written by the staff callables and the bootstrap script only (see [staff-console.md](staff-console.md#what-is-audited)) | staff `audit.read` | none (server) |
| `technician_applications/{id}` | Leta-network applications (from `/tech-onboarding.html` via `POST /api/tech/onboard`) + `review{ status, by, at, notes }` | staff `techs.vet` | staff `techs.vet` update (`review`, `status`, `updatedAt`) |
| `ingest_runs/{runId}`, `sources_health/{sourceId}`, `ingest_state/{sourceId}` | Aggregator telemetry | staff `sources.manage` | none (aggregator) |
| `config/aggregator` | Connector settings editable by staff (board tokens, feeds, enabled flags); the console stamps `updatedAt`, `updatedBy` | staff `sources.manage` | staff `sources.manage` |
| `stats/public` | `{ openJobs, byGroup: {}, sources, updatedAt }` | public | none (aggregator) |
| `stripe_events/{eventId}` | Processed Stripe webhook ids (idempotency) | none | none (server) |
| `mercury_webhooks/{eventId}` | Verified Mercury webhook events, stored once per event id (`create()`, a redelivery never overwrites) + `receivedAt` | none | none (server) |
| `tickets`, `offers`, `live_sessions`, `escalations` | Legacy mobile-app collections — see [Mobile app](#mobile-app-collections-legacy-app) | per party | per party, field-limited |

### `users/{uid}` fields

| Field | Written by | Notes |
| --- | --- | --- |
| `role, email, displayName, createdAt` | owner at signup | `role` is one of the self-serve roles and never changes afterwards |
| `phone, state, zip, radiusMiles, skills[], bio, companyName, updatedAt` | owner (web portals) | |
| `city`, `certifications` | owner | Not protected; must stay owner-writable. `certifications` is an array or a comma/semicolon/newline-separated string. `applyToJob` copies them to `applications.techCity` / `techCertifications`. No Leta UI writes them to `users/{uid}` yet: the tech-onboarding form uses the same field names but stores them in `technician_applications`, and the web tech portal's profile form doesn't have them (planned) |
| `isActive` | owner (mobile app) | **Field-tech online toggle** for dispatch — not an account status, and not staff-managed |
| `techProfile`, `location`, `tenantId`, `rating` | mobile app / server | See [FIRESTORE_SCHEMA.md](../FIRESTORE_SCHEMA.md). `tenantId` and `rating` are protected |
| `verified` | `techs.vet` staff | Leta Verified badge (boolean). The only place the badge lives — there is no `entitlements.verified` |
| `vetting` | Stripe webhook, then `techs.vet` staff | `{ status, requestedAt, source, reviewedBy?, reviewedAt? }`. The webhook sets `{ status: 'requested', requestedAt, source: 'verified_badge' }` after a `verified_badge` purchase; staff record the decision. A `notes` key is **rejected** — reviewer notes go to `staff_notes/{uid}.vettingNotes` because the tech can read this doc |
| `accountStatus` | `clients.manage` staff | `'active'` \| `'suspended'`. Suspended accounts are refused by `clientSaveJobs`, `clientJobAction`, `applyToJob`, `acceptOffer` and `joinLiveSession` (`permission-denied`, "This account is suspended — contact support.") |
| `flags`, `accountNotes` | legacy (staff) | **Deprecated** — now in `staff_notes/{uid}`. Protected; `clients.manage` may only delete them (see [pending migrations](#pending-data-migrations-ops)) |

### `entitlements/{uid}`

Written only by the backend (Stripe webhook, `ensureStripeCustomer`, job callables that start or pause a boost).

```text
{
  plan: 'free'|'pro'|'business'|'bid_desk',   // highest-priority live subscription
  status,                                     // that subscription's Stripe status ('none' when free)
  currentPeriodEnd, subscriptionId,
  subscriptions: { [subId]: { plan, planId, status, currentPeriodEnd, cancelAtPeriodEnd } },
  stripeCustomerId,
  verifiedReview?: { status: 'paid', paidAt, sessionId },   // Leta Verified purchase (review requested)
  addOns: [
    { plan: 'boost', until: ISO|null, pending?: true, jobId, sessionId },   // one-off boost
    { plan, until: currentPeriodEnd, subscriptionId },                       // secondary subscription
  ],
  updatedAt
}
```

- **Plan comes from the price.** The webhook maps the subscription's current `items.data[].price.id` to a plan through the `STRIPE_PRICE_*` env vars (`logic.subscriptionPlanId`); `metadata.planId` (set once at checkout) is ignored, so Billing Portal plan switches are honoured in both directions. A subscription moved to a price Leta doesn't map — including the old price after you rotate a `STRIPE_PRICE_*` value — is **removed** from `subscriptions` on its next event (a warning is logged). `customer.subscription.*` events re-read the subscription from Stripe (`stripe.subscriptions.retrieve`), so late or retried events can't overwrite newer state.
- **Feature checks** use core `activePlans()`: the primary plan counts only when `status` is `active`/`trialing`; a secondary-subscription add-on counts only when its subscription's status (in `subscriptions`) is `active`/`trialing`, so `past_due` turns features off for both. One-off add-ons count until `until`; a pending boost (`until: null`) counts as active.
- Boost purchases are recorded once per Checkout session id (a retried webhook doesn't add the days twice).

### Boosts

A $29 boost (`client_boost`) buys **14 days of featured placement while the job is live** (`status == 'open'`):

- Paid for a live job → `featured: true`, `featuredUntil = max(now, current featuredUntil) + 14 days` (a second boost extends a running one).
- Paid for a job that isn't live (in review, rejected, closed…) → the days are parked as `boostPendingDays` and the add-on is stored as `{ until: null, pending: true }`.
- **Pause/resume rule:** boost time only counts while the job is `open`. When a live, boosted job leaves `open` (client edits it back into review or to a draft, client closes it, staff reject or close it, housekeeping expires it), it gets `featured: false`, `featuredUntil: null` and `boostPendingDays = days already parked + days remaining` — so `boostPendingDays` can be **fractional** (e.g. `9.5`). When the job goes `open` again (staff approve, `clientJobAction` publish/reopen with auto-approve, or a `clientSaveJobs` auto-approve), the whole parked amount starts (or extends a boost still running) and `boostPendingDays` becomes `null`. Matching `entitlements.addOns` boost records go back to `{ until: null, pending: true }` while paused and get the real `until` when the boost restarts.
- Edits keep parked days; reject/close keep the credit. `clientJobAction` `delete` on a draft that still has parked days is refused (`failed-precondition`).
- `platformHousekeeping` un-features boosts whose `featuredUntil` has passed.

### Mobile app collections (legacy app)

The Expo app in `app/` is not being revamped, but production rules keep its legitimate flows working. Access is **per ticket party only** — never by role alone (anyone can self-register as a tech). Field-level schema: [FIRESTORE_SCHEMA.md](../FIRESTORE_SCHEMA.md). Ops staff with `dispatch.manage` (claim + active `staff/{uid}`) keep full access.

| Path | Read | Write |
| --- | --- | --- |
| `tickets/{id}` | parties: `customerId`, `assignedTechId`, `remoteTechId`, own-tenant partner (`partnerId`), ops | **create:** a `customer` for themselves (`status: 'pending'`, unassigned, `payment: { status: 'unpaid' }`, `pricing` only `estimateMin/estimateMax/currency`) or an own-tenant partner (`partnerDispatcherId == uid`, `payment: { status: 'partner_billed' }`). **Update (field-limited per party):** customer — `description`, `notes`, append-only `photos` until the ticket is completed or cancelled; cancel (`status: 'cancelled'`, `cancelledAt`, `cancelReason` ≤ 500) while `pending`/`assigned`/`en_route`; rate a completed job once (`rating` number 1–5, `review` ≤ 2000, `ratedAt`). Assigned tech — `status` (no reopening a completed job), append-only `photos`, write-once `signatureUrl`, `notes`, `completedAt`. Remote expert — `status`/`notes` while `escalated`/`in_progress`. Partner — work-order fields, `cancelledAt`/`cancelReason`, `partnerApprovedAt`/`partnerApprovedBy` (= self), and `status` only to `completed` or `cancelled` |
| `tickets/{id}/events/{eid}` | parties | parties create, `actorId` must equal the caller (append-only) |
| `tickets/{id}/messages/{mid}` | parties | parties create, `senderId` must equal the caller, `body` ≤ 5000 |
| `offers/{id}` | the offer's `techId`, ops | **create/delete: ops staff (or backend) only.** The tech may only set `status: 'declined'` (+ `declinedAt`) on their own pending offer; acceptance goes through `acceptOffer`. Offers must carry `expiresAt`; a missing or invalid one is treated as expired |
| `live_sessions/{id}` | participants: `fieldTechId`, `remoteTechId`, `partnerDispatcherId`, own-tenant partner, ops | created only by `createLiveSession` / `createTicketChannelCall`; participants may only end it (`status: 'ended'`, `endedAt`) |
| `live_sessions/{id}/signals/{sid}` | participants | participants append `type` `offer`/`answer`/`ice`; no edits |
| `escalations/{id}` | `fieldTechId`, `remoteTechId`, ops; **Leta Verified `remote_tech`** accounts (`users.verified == true`) see rows with `status == 'waiting'` | created only by `createLiveSession`; claimed only by `joinLiveSession`; the attached expert may set `status` `resolved`/`closed` |

Server-only ticket fields after create: `payment` (`createPaymentIntent` + Stripe webhook), `assignedTechId` + `payout` (`acceptOffer`), `remoteTechId` (`joinLiveSession` — the only way it is set), `activeSessionId` (`createLiveSession` / `createTicketChannelCall`).

Session shapes: `createLiveSession` writes `live_sessions/{id}` = `{ ticketId, escalationId, fieldTechId, remoteTechId: null, purpose: 'overwatch', status: 'waiting', roomId, createdBy, createdAt }` and `escalations/{id}` = `{ ticketId, sessionId, fieldTechId, remoteTechId: null, status: 'waiting', priority, createdAt }`. `joinLiveSession` sets `remoteTechId` and `status: 'active'` (+ `joinedAt`) on the session and its escalation, and `remoteTechId` on the ticket.

**Storage** (`storage.rules`): `tickets/{ticketId}/**` — ticket parties read; parties upload **new** images/PDFs < 10 MB (no overwrite, no delete). `signatures/{ticketId}/{file}` — parties read; the assigned tech, the customer or ops create it **once** (image < 2 MB; no overwrite or delete). Partner matching uses the `tenantId` claim and needs a non-empty `partnerId`. `users/{uid}/public/**` — any signed-in user reads; owner writes images < 5 MB. Other `users/{uid}/**` (incl. Leta Verified documents under `vetting/`) — owner and `techs.vet` staff only.

**Mobile-app flows that stay denied** (they were already broken or inherently insecure):

- **Customer offer generation.** `CreateTicket`'s `listActiveFieldTechs()` (customer queries users by role/`isActive`) and `createOffersForTicket()` (customer writes offers) are denied: the ticket is created, then the screen shows "Could not create ticket". Offer generation must move to trusted backend code (e.g. an `onDocumentCreated('tickets/{id}')` trigger or a dispatch callable). Today only ops staff can create offers, and no UI does it yet.
- **Unverified remote experts** (`remote_tech` without `users.verified`) can't read the escalation queue. They could never join a session anyway.
- **Signature retry.** `signatures/{id}/signature.png` is write-once: if the upload succeeds and the following `signatureUrl` ticket update fails, the app can't re-upload; ops must fix it with the Admin SDK.
- Clients can't delete or overwrite ticket media.

### Pending data migrations (ops)

- **Legacy staff-only fields** `users/{uid}.flags`, `users/{uid}.accountNotes` and `support_tickets/{id}.internalNotes` are still readable by the subject/requester on old docs. Rules allow exactly one client-side fix: `clients.manage` staff may `updateDoc(users/{uid}, { accountNotes: deleteField(), flags: deleteField(), updatedAt })` (combinable with an `accountStatus` change) and `support.handle` staff may `updateDoc(support_tickets/{id}, { internalNotes: deleteField(), updatedAt })`; neither can set these fields to a value. A one-time Admin SDK backfill should copy them into `staff_notes/{uid}` (`accountNotes`, `flags`, plus `users.vetting.notes` → `vettingNotes`) and `support_tickets/{id}/internal/notes` (`{ text, updatedAt, updatedBy: 'migration' }`), then delete the source fields. Legacy `vetting.notes` is dropped automatically the next time a vetter saves a decision (the console rewrites the whole `vetting` map); until then a vetter update that doesn't rewrite `vetting` is rejected.
- **Partner docs without a tenant** (see [Identity & roles](#identity--roles)): set `tenantId: 'partner_<uid>'` with the Admin SDK.

### Required composite indexes (see `firestore.indexes.json`)

- `jobs`: `status ASC, visibility ASC, postedAt DESC` (public board)
- `jobs`: `clientId ASC, postedAt DESC` (client's jobs); `clientId ASC, status ASC` (active-job count)
- `jobs`: `status ASC, postedAt DESC` (staff moderation queue)
- `jobs`: `featured ASC, featuredUntil ASC`; `status ASC, expiresAt ASC` (housekeeping)
- `applications`: `clientId ASC, createdAt DESC`; `techId ASC, createdAt DESC`; `jobId ASC, createdAt DESC`
- `support_tickets`: `requesterId ASC, createdAt DESC`; `status ASC, updatedAt DESC`; `category ASC, updatedAt DESC`
- collection group `alerts`: `active ASC` (aggregator alert matching)
- plus the mobile-app, aggregator, vetting and audit-log indexes listed in the file

## Callable Cloud Functions (`httpsCallable(getFunctions(app, 'us-east1'), name)`)

Errors use standard `HttpsError` codes (`unauthenticated`, `permission-denied`, `invalid-argument`, `failed-precondition`, `resource-exhausted`, `not-found`, `already-exists`).

| Name | Who | Input | Output |
| --- | --- | --- | --- |
| `clientSaveJobs` | `customer`, or **active** staff with `jobs.publish` (claim + active `staff/{uid}`) | `{ jobs: [draftJob], publish: boolean }` (≤ 25 per call; Business and staff ≤ 500) | `{ saved: [{ id, status }], errors: [{ index, message }] }` — server re-normalizes with `createJob`, sets `clientId`, `sourceId: 'leta-client'`, status `draft`, `pending_review` (or `open` with auto-approve); enforces the active-job limit (none for staff). Writes in one transaction. Two rows resolving to the same doc id: the later one goes into `errors` ("This job is already in this batch (same id or external id). Only the first copy was saved.") |
| `clientJobAction` | job owner who is a `customer` or an active staff poster | `{ id, action: 'publish'\|'close'\|'reopen'\|'delete' }` | `{ id, status }` (`delete` only for drafts; refused with `failed-precondition` while the draft has parked boost days). Publish/reopen fail with `failed-precondition` once `expiresAt` has passed. Other callers: `permission-denied` "Only client accounts can manage jobs."; a deactivated staffer's stale token: "Your staff account is inactive." |
| `applyToJob` | `field_tech` | `{ jobId, note?, rate?, availability? }` | `{ applicationId }` — job must be `open` with `applyMode: 'leta'`; one application per tech per job; snapshots `techSkills`, `techState`, `techCity` (≤ 80 chars), `techCertifications` (≤ 20 × 80 chars), `techVerified`, `techPro` |
| `updateApplication` | client owner / staff / tech (withdraw) | `{ applicationId, status }` | `{ applicationId, status }` |
| `staffModerateJob` | `jobs.moderate` | `{ id, action: 'approve'\|'reject'\|'close'\|'feature'\|'unfeature', reason? }` | `{ id, status, featured }` — `approve` fails with `failed-precondition` once `expiresAt` has passed |
| `staffPublishJob` | `jobs.publish` | `{ job }` | `{ id }` — created as `sourceId: 'leta'`, `status: 'open'` |
| `staffInvite` | `staff.manage` | `{ email, name, title }` | `{ uid, created }`. An email that already has a `staff/{uid}` record (active or not, including your own) → `already-exists` ("That email is already a Leta staff account. Change its title or status in Staff & titles instead." — use `staffUpdate`). `created: false` **always** means an existing Auth account Leta didn't create was taken over: random password, non-password providers unlinked, MFA cleared, `emailVerified: false`, sessions revoked. The console must then call `sendPasswordResetEmail(auth, email)` so the invitee sets a password (it does so for every invite) |
| `staffUpdate` | `staff.manage` | `{ uid, title?, active? }` | `{ uid, title, active }` — cannot remove the last active founder or change your own access; revokes refresh tokens on change |
| `createCheckoutSession` | signed in | `{ planId, jobId? }` (`planId` ∈ `CHECKOUT_PLAN_IDS`; `jobId` required for `client_boost`, own job, `open` or `pending_review`) | `{ url }` — redirect to Stripe Checkout; returns `failed-precondition` if Stripe or the plan's price isn't configured |
| `createBillingPortalSession` | signed in with a Stripe customer | `{}` | `{ url }` |

Suspended accounts (`users.accountStatus == 'suspended'`) are refused by `clientSaveJobs`, `clientJobAction` and `applyToJob` with `permission-denied`.

Existing callables kept (mobile app / assistant): `createPaymentIntent`, `acceptOffer` (field tech, own pending unexpired offer, not suspended; assigns the ticket and expires sibling offers in one transaction), `createLiveSession` (assigned tech or active ops staff; no remote expert attached), `joinLiveSession` (Leta Verified `remote_tech`, not suspended; claims a waiting overwatch session once; refuses closed tickets), `createTicketChannelCall`, `joinTicketChannelCall` (partner must have a non-empty `tenantId` claim; overwatch sessions refused), `openclawOpsDigest`, `letaAgentChat`.
Removed (security): `onboardEmployee` (let any user self-promote to admin), `getWorkOrders` (mock data).

Scheduled: `platformHousekeeping` (daily 04:15 America/New_York) un-features expired boosts and closes jobs past `expiresAt` (`closedReason: 'expired'`, pausing any running boost).

HTTP: `stripeWebhook` (signature-verified with `STRIPE_WEBHOOK_SECRET`; events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created|updated|deleted`, `payment_intent.succeeded`). `api` → `POST /webhooks/mercury` **requires `MERCURY_WEBHOOK_SECRET`** (503 without it) and a valid HMAC-SHA256 signature over the raw body (401 otherwise); body ≤ 256 KB; event ids must match `^[A-Za-z0-9_-]{1,128}$`. The accepted header formats are listed in [`functions/README.md`](../../functions/README.md#mercury-webhook) — confirm them against Mercury's webhook docs before turning the webhook on.

Server settings (`functions/.env`, see `functions/.env.example`): `SITE_URL`, `AUTO_APPROVE_CLIENT_JOBS` (default `false` → client jobs wait in the moderation queue; `true` is a **global** switch for every client on every plan), `STAFF_EMAIL_DOMAINS`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_*` (every subscription price — `STRIPE_PRICE_TECH_PRO_MONTHLY`, `STRIPE_PRICE_TECH_PRO_YEARLY`, `STRIPE_PRICE_CLIENT_BUSINESS_MONTHLY`, `STRIPE_PRICE_BID_DESK_MONTHLY` — must be set in production: the webhook uses them to recognise existing subscriptions, not just for checkout), `MERCURY_WEBHOOK_SECRET`.

Email: Firebase Extensions (incl. "Trigger Email") shut down on 2027-03-31, so nothing here depends on them. In-app notifications (`users/{uid}/notifications`) are the default channel; transactional email can be added by calling an email API (e.g. Resend) from a function.

## Tests

- `packages/core`: `npm test` (domain library).
- `functions`: `npm test` (pure business rules in `lib/platform/logic.js`). Needs `npm run install:functions` (from the repo root) first.
- `tests/emulator`: `npm test` — starts the Firestore, Auth and Storage emulators and runs the security-rules suites (`rules.test.js`, `storage.test.js`), the legacy mobile-app rules, callables and Mercury webhook (`legacy.test.js`) and the platform callables end-to-end (`handlers.test.js`). Needs Java 21+, `npm run install:functions` (it uses the `firebase` CLI from `functions/node_modules`) and `npm run install:emulator-tests`.
- Locally, `functions/lib/core.js` loads `packages/core/src` directly, so functions and emulator tests always run the current core source.

## Aggregator HTTP API (`services/aggregator`)

- `POST {aggregatorApiUrl}/v1/import/url` with `Authorization: Bearer <Firebase ID token>`, body `{ url }` → `{ drafts: [job], warnings: [] }`, or `422 { code: 'login_walled', sourceId, message }` for login-walled platforms (UI should switch to "paste the text").
- `aggregatorApiUrl` is configured in `website/assets/js/app-config.js`; empty until the service is deployed (UI hides URL import and offers paste/CSV/JSON).
