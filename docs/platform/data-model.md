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
| `users/{uid}` | Profile — see [users fields](#usersuid-fields) | owner; staff with `clients.manage`, `techs.vet`, `support.handle` or `dispatch.manage` | owner create (self-serve roles only; **refused once `account_deletions/{uid}` exists**); owner update (not protected fields; `notificationPrefs`, `city`, `certifications` validated on create and update); `techs.vet`: `verified`, `vetting`; `clients.manage`: `accountStatus` (+ delete-only of legacy `accountNotes`/`flags`); `staff.manage`: delete |
| `users/{uid}/savedJobs/{jobId}` | `{ jobId, title, sourceName, savedAt }` | owner | owner |
| `users/{uid}/tracker/{id}` | Tech's private application tracker across all platforms: `{ jobId?, title, sourceId, sourceName, url?, status: 'interested'\|'registering'\|'applied'\|'interviewing'\|'won'\|'lost'\|'withdrawn', notes, calc?: {calculator result}, followUpAt?, createdAt, updatedAt }` | owner | owner (free plan: 10 items — enforced in UI; Pro unlimited) |
| `users/{uid}/launchpad/{sourceId}` | Onboarding progress per platform: `{ sourceId, stepsDone: [index], status: 'not_started'\|'in_progress'\|'approved'\|'blocked', notes, updatedAt }` | owner | owner |
| `users/{uid}/alerts/{id}` | Saved search: `{ name, query: <filters.js query>, active, channel: 'in_app'\|'email', createdAt }` | owner | owner |
| `users/{uid}/notifications/{id}` | See [Notifications & push](#notifications--push) | owner | owner may set `read`/`readAt` only, or delete (server creates) |
| `users/{uid}/devices/{deviceId}` | Push devices — see [Push devices](#push-devices) | owner | owner may **delete** only; `registerDevice` / `unregisterDevice` write |
| `staff_notes/{uid}` | Staff-only notes about a user, **never readable by the subject**: `{ accountNotes ≤ 4000, flags[] ≤ 20, vettingNotes ≤ 2000, updatedAt, updatedBy }` | staff with `clients.manage`, `techs.vet`, `support.handle` or `dispatch.manage` | `clients.manage`: `accountNotes`, `flags`; `techs.vet`: `vettingNotes`. `updatedBy` must be the writer and `updatedAt` a timestamp; no delete |
| `jobs/{jobId}` | Normalized jobs (aggregated + Leta + client-posted). Extra fields: `clientId` (client posts), `createdBy` (staff posts), `applicantCount`, `ingest{}`, `moderation{ by, at, action, reason }`, `import{}`, `submittedAt`, `closedReason` (`'expired'` from housekeeping; reset to null when the job goes active again), `featured`, `featuredUntil`, `boostPendingDays` (see [Boosts](#boosts)) | public when `status=='open' && visibility=='public'`; owner (`clientId`) any status; staff (`jobs.moderate`/`jobs.publish`/`dispatch.manage`) | **none** — via callables |
| `applications/{id}` | `{ jobId, jobTitle, techId, techName, techSkills[], techState, techCity, techCertifications[], techVerified, techPro, clientId, note, rate, availability, status: 'submitted'\|'shortlisted'\|'hired'\|'declined'\|'withdrawn', history[], contact?, createdAt, updatedAt }` — the `tech*` fields are a snapshot of the tech's profile taken by `applyToJob` (clients can't read `users/{uid}`). `contact` = `{ tech: { name, email, phone }, client: { name, email, phone } }` (each value string or null) is written by `updateApplication` on the move to `hired` (both sides see each other's details; emails are the **Firebase Auth** emails, client name = `companyName` or `displayName`) and removed if staff move it out of `hired` | tech (own), client (`clientId`), staff `applications.manage` | **none** — via callables |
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
| `config/mobile` | Mobile app remote config — see [config/mobile](#configmobile) | **public** (read before sign-in) | none (`scripts/mobile/set-mobile-config.mjs`, Admin SDK) |
| `account_deletions/{uid}` | Deletion tombstone + 7-year billing record — see [Account deletion](#account-deletion) | staff `clients.manage` or `audit.read` | none (server) |
| `stripe_events/{eventId}` | Processed Stripe webhook ids (idempotency) | none | none (server) |
| `mercury_webhooks/{eventId}` | Verified Mercury webhook events, stored once per event id (`create()`, a redelivery never overwrites) + `receivedAt` | none | none (server) |
| `tickets`, `offers`, `live_sessions`, `escalations` | Legacy mobile-app collections — see [Mobile app](#mobile-app-collections-legacy-app) | per party | per party, field-limited |

### `users/{uid}` fields

| Field | Written by | Notes |
| --- | --- | --- |
| `role, email, displayName, createdAt` | owner at signup | `role` is one of the self-serve roles and never changes afterwards |
| `phone, state, zip, radiusMiles, skills[], bio, companyName, updatedAt` | owner (web portals, mobile app) | `phone` is shared with the other side after a hire (`applications.contact`) |
| `city`, `certifications` | owner (mobile app) | Not protected; must stay owner-writable. Rules: `city` null or a string ≤ 80; `certifications` a list of ≤ 20 (older docs may hold a comma/semicolon/newline-separated string — `applyToJob` accepts both). `applyToJob` copies them to `applications.techCity` / `techCertifications`. The web tech portal's profile form doesn't have them yet; the tech-onboarding form uses the same names but stores them in `technician_applications` |
| `notificationPrefs` | owner (mobile app) | `{ [category]: boolean }` — keys only `job_alerts`, `applications`, `my_jobs`, `offers`, `tickets`, `messages`, `support`, `live`, `account`, `marketing` (rules reject other keys and non-boolean values). A `false` category is never pushed (the inbox doc is still written). Missing key = on |
| `termsAcceptedAt`, `termsVersion` | owner at signup (mobile app) | Recorded with the profile create |
| `isActive` | owner (mobile app) | **Field-tech online toggle** for dispatch — not an account status, and not staff-managed |
| `techProfile`, `location`, `tenantId`, `rating` | mobile app / server | See [FIRESTORE_SCHEMA.md](../FIRESTORE_SCHEMA.md). `tenantId` and `rating` are protected |
| `verified` | `techs.vet` staff | Leta Verified badge (boolean). The only place the badge lives — there is no `entitlements.verified` |
| `vetting` | Stripe webhook, then `techs.vet` staff | `{ status, requestedAt, source, reviewedBy?, reviewedAt? }`. The webhook sets `{ status: 'requested', requestedAt, source: 'verified_badge' }` after a `verified_badge` purchase; staff record the decision. A `notes` key is **rejected** — reviewer notes go to `staff_notes/{uid}.vettingNotes` because the tech can read this doc |
| `accountStatus` | `clients.manage` staff | `'active'` \| `'suspended'`. Suspended accounts are refused by `clientSaveJobs`, `clientJobAction`, `applyToJob`, `updateApplication`, `acceptOffer`, `createLiveSession`, `joinLiveSession` and `createTicketChannelCall` (`permission-denied`, "This account is suspended — contact support.") |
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

### Notifications & push

`users/{uid}/notifications/{id}` (written by `notify()` in `functions/lib/platform/handlers.js` and by the aggregator's job alerts):

```text
{ type, title (≤ 160), body (≤ 600), category, route|null, url|null,
  jobId|null, applicationId|null, supportTicketId|null, alertId? (job_alert), count? (job_alert),
  push?: false,                       // only when a producer opts out of push
  read: false, readAt?, createdAt: Timestamp,
  pushState?: { status: 'sending'|'sent'|'failed', success?, failure?, devices?, error?, at } }   // server-only
```

| type | to | category | route (mobile) | url (web) |
| --- | --- | --- | --- | --- |
| `application.new`, `application.withdrawn` | client | `applications` | `/applicants/<applicationId>` | `/app/client/#applicants` |
| `application.shortlisted` / `hired` / `declined` | tech | `applications` | `/work/applications/<applicationId>` | `/app/tech/#applications` |
| `job.approved`, `job.rejected` (staff moderation) | client | `my_jobs` | `/client/<jobId>` | client portal |
| `verified.requested` (Stripe webhook) | tech | `account` | `/account/plan` | — |
| `support.reply` (`onSupportMessageCreated`) | requester | `support` | `/account/support/<ticketId>` | `/app/client/#support/<id>` for customers, else null |
| `job_alert` (aggregator) | saved-search owner | `job_alerts` | `/jobs/<jobId>` (1 match) or `/jobs?alert=<alertId>` | `/jobs.html…` |
| `ticket.cancelled` (account deletion of the customer) | assigned tech | `tickets` | — | — |

Ids in routes are URI-encoded. `category` defaults from the type (`logic.notificationCategory`) for older docs. Older aggregator docs may have an ISO-string `createdAt`; `scripts/mobile/fix-notification-createdAt.mjs` converts them, and readers should accept both until it has run.

**Push (`onNotificationCreated`, `functions/lib/platform/push.js`).** Every new notification doc is pushed with FCM HTTP v1 (firebase-admin `messaging().sendEach`, default service account — no extra secret) to the user's `devices` with `enabled == true` (≤ 20). Skipped when `push === false`, `createdAt` is more than 24 h old, `users/{uid}` is missing (deleted account) or `notificationPrefs[category] === false`. At-least-once delivery is made idempotent by claiming `pushState` in a transaction first. Tokens answering `registration-token-not-registered`, `invalid-registration-token` or a token-level `invalid-argument` are pruned. Message (one per token):

```text
notification { title, body? }
data { notificationId, uid, type, category, route, url, jobId?, applicationId?, supportTicketId?, alertId?,
       body: JSON.stringify(all of the above) }        // strings only; expo-notifications → content.data
android { priority: 'normal', collapseKey?: 'job_alert:<alertId>',
          notification { channelId: <category>, tag: 'job_alert:<alertId>' | <notificationId>, color: '#2563EB' } }
apns { headers { 'apns-priority': '5', 'apns-collapse-id'?: 'job_alert:<alertId>' },
       payload { aps { sound: 'default', 'thread-id': <category> } } }
```

The app must create Android notification channels whose ids are the category names. The Firebase Cloud Messaging API (V1) must be enabled on the project.

### Push devices

`users/{uid}/devices/{deviceId}` — written only by `registerDevice` / `unregisterDevice`; the owner may read and delete.

```text
{ deviceId, provider: 'fcm', token, platform: 'android'|'ios', appVersion, appBuild,
  osVersion|null, deviceModel|null, locale|null, timezone|null,
  enabled: true, createdAt, updatedAt, lastSeenAt, expireAt }      // Timestamps; expireAt = lastSeenAt + 270 days
```

- A token lives under exactly one user and one `deviceId`: `registerDevice` deletes every other copy (collection-group query on `token`), so a phone that switches accounts stops receiving the previous account's notifications.
- At most 10 devices per user (least recently seen removed). A Firestore TTL policy on `devices.expireAt` removes devices that haven't re-registered for 270 days — the app should call `registerDevice` on every launch / token refresh.

### `config/mobile`

Public-read; written only by `scripts/mobile/set-mobile-config.mjs` (dry run by default, `--apply`; writes an `audit_log` entry `config.mobile.update`).

```text
{ android: { minBuild, latestBuild, storeUrl }, ios: { minBuild, latestBuild, storeUrl|null },
  maintenance: { active, message|null },
  features: { pushNotifications, alertDeliveryAllPlans, contactAfterHire, ... },   // known app flag names only
  supportUrl, deleteAccountUrl, updatedAt, updatedBy }
```

`minBuild` forces an update, `latestBuild` suggests one. A flag can only switch off (or on) a feature the build contains.

### Account deletion

`deleteMyAccount` (app: Account → Delete account; web: `/delete-account.html`) and `scripts/staff/delete-account.mjs` (requests by email) run the same code, `functions/lib/platform/accountDeletion.js`. Deletion is immediate (no grace period).

1. `account_deletions/{uid}` = `{ uid, status: 'started', requestedAt, source: 'android'|'ios'|'web'|'staff', role, reason, requestedBy, attempts, email (until completed), steps: {} }`. From here the rules refuse to re-create `users/{uid}`.
2. Auth user disabled, refresh tokens revoked.
3. Stripe: every `active`/`trialing`/`past_due`/`unpaid`/`incomplete` subscription cancelled at once **without a prorated refund**; the customer is kept with `metadata.deleted = 'true'`. `{ stripeCustomerId, subscriptionIds, plan, status, cancelledSubscriptionIds }` copied to `account_deletions.billing`, then `entitlements/{uid}` deleted. Skipped (`steps.stripe: 'skipped-not-configured'`) when Stripe isn't configured.
4. Data:

| Data | Action |
| --- | --- |
| `users/{uid}` + `savedJobs`, `tracker`, `launchpad`, `alerts`, `notifications`, `devices` | recursive delete |
| `jobs` the user posted | `draft`/`pending_review`/`rejected` deleted; `open` → `closed`, `closedReason: 'account_deleted'`, running boost parked; every kept job gets `poster.name: null` |
| `applications` the user sent | deleted (job `applicantCount` decremented), except `hired`: `techName: 'Former Leta technician'`, skills/city/certifications/note/rate/availability cleared, `contact.tech` removed |
| `applications` to the user's jobs | kept for the technicians; `contact.client` removed |
| `support_tickets` the user opened | recursive delete, except `billing`/`compliance`: kept with `requesterEmail: null`, `requesterDeleted: true` for **2 years** |
| `staff_notes/{uid}` | deleted except `flags` (fraud prevention, **2 years**) |
| `technician_applications` with the Auth email; `mailing_list/{email}` | deleted |
| legacy `tickets` the user ordered | `pending`/`assigned` → `cancelled` (`cancelReason: 'account_deleted'`, pending offers expired, assigned tech notified); finished ones keep financial fields but lose free text and contact details (`description`, `notes`, `accessNotes`, `poc`, `review`, contact fields; address reduced to city/state/ZIP) |
| legacy `tickets` assigned to the user (tech) | `assigned` → back to `pending`, unassigned, `tech_unassigned` event; finished ones keep the uid (payout records) |
| legacy pending `offers` to the user | `declined` |
| `live_sessions` / `escalations` the user is in | ended / closed; `signals` (SDP/ICE = IP addresses) deleted |
| partner tenant's open tickets | `cancelled` |
| Storage `users/{uid}/**` | deleted |
| `audit_log`, `stripe_events` | kept (uid only, up to 7 years) |

5. Auth user deleted.
6. `account_deletions/{uid}` → `{ status: 'completed', completedAt, counts, result: { deletedAt, retained }, retained: { supportTicketIds, staffFlags }, retainUntil: { support, staffFlags, record (7 years) }, purgeAt, sweepAfter: now + 2 h }` (the `email` is removed) and an `audit_log` entry `account.delete`.

Retention values are **founder defaults pending legal review**; they are mirrored on `/delete-account.html`, `privacy.html#retention-after-deletion` and in the callable's `retained` lines (`logic.retainedLines`).

`platformHousekeeping` (daily) also: retries `started` runs older than 1 h and `failed` runs (up to 5 attempts — after that, run the staff script); once `sweepAfter` passes, re-sweeps `users/{uid}`, `entitlements/{uid}` and Storage (an ID token stays valid for up to an hour after revocation) and records `sweepFound`; at `purgeAt`, deletes retained support tickets / staff flags whose time is up and, after 7 years, the record itself.

### Pending data migrations (ops)

- **Legacy staff-only fields** `users/{uid}.flags`, `users/{uid}.accountNotes` and `support_tickets/{id}.internalNotes` are still readable by the subject/requester on old docs. Rules allow exactly one client-side fix: `clients.manage` staff may `updateDoc(users/{uid}, { accountNotes: deleteField(), flags: deleteField(), updatedAt })` (combinable with an `accountStatus` change) and `support.handle` staff may `updateDoc(support_tickets/{id}, { internalNotes: deleteField(), updatedAt })`; neither can set these fields to a value. A one-time Admin SDK backfill should copy them into `staff_notes/{uid}` (`accountNotes`, `flags`, plus `users.vetting.notes` → `vettingNotes`) and `support_tickets/{id}/internal/notes` (`{ text, updatedAt, updatedBy: 'migration' }`), then delete the source fields. Legacy `vetting.notes` is dropped automatically the next time a vetter saves a decision (the console rewrites the whole `vetting` map); until then a vetter update that doesn't rewrite `vetting` is rejected.
- **Partner docs without a tenant** (see [Identity & roles](#identity--roles)): set `tenantId: 'partner_<uid>'` with the Admin SDK.
- **String `createdAt` on aggregator notifications**: `node scripts/mobile/fix-notification-createdAt.mjs` (dry run) then `--apply` converts them to Timestamps (the aggregator writes Timestamps from now on).

### Required composite indexes (see `firestore.indexes.json`)

- `jobs`: `status ASC, visibility ASC, postedAt DESC` (public board)
- `jobs`: `clientId ASC, postedAt DESC` (client's jobs); `clientId ASC, status ASC` (active-job count)
- `jobs`: `status ASC, postedAt DESC` (staff moderation queue)
- `jobs`: `featured ASC, featuredUntil ASC`; `status ASC, expiresAt ASC` (housekeeping)
- `applications`: `clientId ASC, createdAt DESC`; `techId ASC, createdAt DESC`; `jobId ASC, createdAt DESC`
- `support_tickets`: `requesterId ASC, createdAt DESC`; `status ASC, updatedAt DESC`; `category ASC, updatedAt DESC`
- collection group `alerts`: `active ASC` (aggregator alert matching)
- `devices.token`: single-field `ASC` at collection and **collection-group** scope (`registerDevice` dedupe); **TTL** on `devices.expireAt` (in `fieldOverrides`, `"ttl": true` — deployed by `firebase deploy --only firestore:indexes`; equivalent: `gcloud firestore fields ttls update expireAt --collection-group=devices --enable-ttl`)
- `account_deletions`: `status ASC, requestedAt ASC` (housekeeping retries)
- plus the mobile-app, aggregator, vetting and audit-log indexes listed in the file

## Callable Cloud Functions (`httpsCallable(getFunctions(app, 'us-east1'), name)`)

Errors use standard `HttpsError` codes (`unauthenticated`, `permission-denied`, `invalid-argument`, `failed-precondition`, `resource-exhausted`, `not-found`, `already-exists`). Where an app needs to branch, `details` carries a stable code (below); `message` stays the human-readable text the web shows. App Check is plumbed through `platformCallable(handler, opts)` and **not enforced** yet.

| Name | Who | Input | Output |
| --- | --- | --- | --- |
| `clientSaveJobs` | `customer`, or **active** staff with `jobs.publish` (claim + active `staff/{uid}`) | `{ jobs: [draftJob], publish: boolean }` (≤ 25 per call; Business and staff ≤ 500) | `{ saved: [{ id, status }], errors: [{ index, code, message, limit? }] }` — `code` ∈ `'validation'` \| `'duplicate'` \| `'not_editable'` \| `'active_limit'` (with `limit`); a batch over the plan's size → `resource-exhausted`, `details: { code: 'batch_limit', limit }`. server re-normalizes with `createJob`, sets `clientId`, `sourceId: 'leta-client'`, status `draft`, `pending_review` (or `open` with auto-approve); enforces the active-job limit (none for staff). Writes in one transaction. Two rows resolving to the same doc id: the later one goes into `errors` ("This job is already in this batch (same id or external id). Only the first copy was saved.") |
| `clientJobAction` | job owner who is a `customer` or an active staff poster | `{ id, action: 'publish'\|'close'\|'reopen'\|'delete' }` | `{ id, status }` — over the active-job limit → `resource-exhausted`, `details: { code: 'active_limit', limit }` (`delete` only for drafts; refused with `failed-precondition` while the draft has parked boost days). Publish/reopen fail with `failed-precondition` once `expiresAt` has passed. Other callers: `permission-denied` "Only client accounts can manage jobs."; a deactivated staffer's stale token: "Your staff account is inactive." |
| `applyToJob` | `field_tech` | `{ jobId, note?, rate?, availability? }` | `{ applicationId }` — job must be `open` with `applyMode: 'leta'`; one application per tech per job; snapshots `techSkills`, `techState`, `techCity` (≤ 80 chars), `techCertifications` (≤ 20 × 80 chars), `techVerified`, `techPro` |
| `updateApplication` | client owner / staff / tech (withdraw) | `{ applicationId, status }` | `{ applicationId, status }` — refused for suspended callers; the move to `hired` writes `applications.contact`, leaving `hired` (staff) removes it. A withdrawn tech may apply again (`applyToJob` reuses the same doc, `applicantCount` unchanged) |
| `deleteMyAccount` | signed in, **not staff** | `{ confirm: 'DELETE', reason?: string ≤ 500, source: 'android'\|'ios'\|'web' }` | `{ status: 'deleted', deletedAt: ISO, retained: string[] }` (lines to show the user). Errors: `unauthenticated`; `invalid-argument`; `failed-precondition` + `details { reason: 'requires-recent-login' }` when the ID token's `auth_time` is over 5 min old (re-authenticate, then `getIdToken(true)`); `failed-precondition` + `details { reason: 'active-work', ticketIds }` (on-demand work under way); `permission-denied` for staff / `staff_inactive`; `internal` when a step failed (sign-in already disabled; retried by housekeeping). Idempotent: a repeat call after completion returns the same result. See [Account deletion](#account-deletion). 300 s timeout |
| `registerDevice` | signed in | `{ deviceId: /^[A-Za-z0-9_-]{16,64}$/, provider: 'fcm', token ≤ 4096, platform: 'android'\|'ios', appVersion ≤ 32, appBuild: integer, osVersion? ≤ 32, deviceModel? ≤ 80, locale? ≤ 35, timezone? ≤ 64 }` | `{ deviceId }` — see [Push devices](#push-devices). Errors: `unauthenticated`, `invalid-argument` |
| `unregisterDevice` | signed in | `{ deviceId }` | `{ removed: boolean }` (call before sign-out) |
| `staffModerateJob` | `jobs.moderate` | `{ id, action: 'approve'\|'reject'\|'close'\|'feature'\|'unfeature', reason? }` | `{ id, status, featured }` — `approve` fails with `failed-precondition` once `expiresAt` has passed |
| `staffPublishJob` | `jobs.publish` | `{ job }` | `{ id }` — created as `sourceId: 'leta'`, `status: 'open'` |
| `staffInvite` | `staff.manage` | `{ email, name, title }` | `{ uid, created }`. An email that already has a `staff/{uid}` record (active or not, including your own) → `already-exists` ("That email is already a Leta staff account. Change its title or status in Staff & titles instead." — use `staffUpdate`). `created: false` **always** means an existing Auth account Leta didn't create was taken over: random password, non-password providers unlinked, MFA cleared, `emailVerified: false`, sessions revoked. The console must then call `sendPasswordResetEmail(auth, email)` so the invitee sets a password (it does so for every invite) |
| `staffUpdate` | `staff.manage` | `{ uid, title?, active? }` | `{ uid, title, active }` — cannot remove the last active founder or change your own access; revokes refresh tokens on change |
| `createCheckoutSession` | signed in | `{ planId, jobId? }` (`planId` ∈ `CHECKOUT_PLAN_IDS`; `jobId` required for `client_boost`, own job, `open` or `pending_review`) | `{ url }` — redirect to Stripe Checkout; returns `failed-precondition` if Stripe or the plan's price isn't configured |
| `createBillingPortalSession` | signed in with a Stripe customer | `{}` | `{ url }` |

Suspended accounts (`users.accountStatus == 'suspended'`) are refused by `clientSaveJobs`, `clientJobAction`, `applyToJob` and `updateApplication` with `permission-denied`.

Existing callables kept (mobile app / assistant): `createPaymentIntent`, `acceptOffer` (field tech, own pending unexpired offer, not suspended; assigns the ticket and expires sibling offers in one transaction), `createLiveSession` (assigned tech or active ops staff; no remote expert attached), `joinLiveSession` (Leta Verified `remote_tech`, not suspended; claims a waiting overwatch session once; refuses closed tickets), `createTicketChannelCall`, `joinTicketChannelCall` (partner must have a non-empty `tenantId` claim; overwatch sessions refused; malformed ids → `invalid-argument`), `openclawOpsDigest`, `letaAgentChat` (empty or > 4000-character message → `invalid-argument`).
Removed (security): `onboardEmployee` (let any user self-promote to admin), `getWorkOrders` (mock data).

Scheduled: `platformHousekeeping` (daily 04:15 America/New_York) un-features expired boosts and closes jobs past `expiresAt` (`closedReason: 'expired'`, pausing any running boost), then runs account-deletion maintenance (retries, second sweep, retention purge — see [Account deletion](#account-deletion)).

Firestore triggers: `syncUserRoleClaims` (`users/{uid}` written), `onNotificationCreated` (`users/{uid}/notifications/{id}` created → push; `retry: false`), `onSupportMessageCreated` (`support_tickets/{id}/messages/{mid}` created with `senderRole == 'staff'` → `support.reply` notification, id `support-<ticketId>-<messageId>` so a redelivery doesn't notify twice).

HTTP: `stripeWebhook` (signature-verified with `STRIPE_WEBHOOK_SECRET`; events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created|updated|deleted`, `payment_intent.succeeded`). `api` → `POST /webhooks/mercury` **requires `MERCURY_WEBHOOK_SECRET`** (503 without it) and a valid HMAC-SHA256 signature over the raw body (401 otherwise); body ≤ 256 KB; event ids must match `^[A-Za-z0-9_-]{1,128}$`. The accepted header formats are listed in [`functions/README.md`](../../functions/README.md#mercury-webhook) — confirm them against Mercury's webhook docs before turning the webhook on.

Server settings (`functions/.env`, see `functions/.env.example`): `SITE_URL`, `AUTO_APPROVE_CLIENT_JOBS` (default `false` → client jobs wait in the moderation queue; `true` is a **global** switch for every client on every plan), `STAFF_EMAIL_DOMAINS`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_*` (every subscription price — `STRIPE_PRICE_TECH_PRO_MONTHLY`, `STRIPE_PRICE_TECH_PRO_YEARLY`, `STRIPE_PRICE_CLIENT_BUSINESS_MONTHLY`, `STRIPE_PRICE_BID_DESK_MONTHLY` — must be set in production: the webhook uses them to recognise existing subscriptions, not just for checkout), `MERCURY_WEBHOOK_SECRET`.

Email: Firebase Extensions (incl. "Trigger Email") shut down on 2027-03-31, so nothing here depends on them. In-app notifications (`users/{uid}/notifications`) are the default channel; transactional email can be added by calling an email API (e.g. Resend) from a function.

## Tests

- `packages/core`: `npm test` (domain library).
- `functions`: `npm test` (pure business rules in `lib/platform/logic.js`; push payloads, device input and deletion plans in `test/mobile.test.js`). Needs `npm run install:functions` (from the repo root) first.
- `tests/emulator`: `npm test` — starts the Firestore, Auth and Storage emulators and runs the security-rules suites (`rules.test.js`, `storage.test.js`), the legacy mobile-app rules, callables and Mercury webhook (`legacy.test.js`) the platform callables end-to-end (`handlers.test.js`), account deletion, devices, push fan-out (FCM mocked), notifications and contact-after-hire (`mobile.test.js`) and the ops scripts (`scripts.test.js`). Needs Java 21+, `npm run install:functions` (it uses the `firebase` CLI from `functions/node_modules`) and `npm run install:emulator-tests`.
- Locally, `functions/lib/core.js` loads `packages/core/src` directly, so functions and emulator tests always run the current core source.

## Aggregator HTTP API (`services/aggregator`)

- `POST {aggregatorApiUrl}/v1/import/url` with `Authorization: Bearer <Firebase ID token>`, body `{ url }` → `{ drafts: [job], warnings: [] }`, or `422 { code: 'login_walled', sourceId, message }` for login-walled platforms (UI should switch to "paste the text").
- `aggregatorApiUrl` is configured in `website/assets/js/app-config.js`; empty until the service is deployed (UI hides URL import and offers paste/CSV/JSON).
