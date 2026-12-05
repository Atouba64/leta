# Leta data model & backend API

Firestore project `leta-e7d8d` (database `(default)`), Cloud Functions v2 in `us-east1`.
The **normalized Job** shape is defined in code — [`packages/core/src/schema.js`](../../packages/core/src/schema.js) — and is the contract for every collection that stores jobs.

## Identity & roles

| Who | `users/{uid}.role` | Auth custom claims | How it's assigned |
| --- | --- | --- | --- |
| Technician | `field_tech` | `{ role: 'field_tech' }` | Self-serve signup |
| Client (business or person hiring) | `customer` | `{ role: 'customer' }` | Self-serve signup |
| Partner dispatcher (mobile app) | `partner_dispatcher` | `{ role, tenantId: 'partner_<uid>' }` | Self-serve (app) |
| Remote tech (mobile app) | `remote_tech` | `{ role: 'remote_tech' }` | Self-serve (app) |
| **Leta staff** | `staff` | `{ role: 'staff', staffTitle, perms: [...] }` | **Only** via `staffInvite` (or the bootstrap script for the first founder) |

- Staff permissions are derived from the **title** the account was created with — see [`packages/core/src/rbac.js`](../../packages/core/src/rbac.js) (`STAFF_TITLES`, `PERMISSIONS`, `CONSOLE_MODULES`).
- Users can never write `role`, `tenantId`, `staffTitle`, `perms`, `plan` or `verified` on their own user doc (Firestore rules).
- Legacy roles `admin` / `employee` / `support` are **not trusted** any more (the old `onboardEmployee` callable and user-doc rules let anyone self-assign them). `syncUserRoleClaims` clears their claims. The first founder is created with `scripts/staff/bootstrap-founder.mjs`; everyone else is invited from the staff console.
- Staff accounts are **separate** from client/technician accounts: `staffInvite` refuses an email that already has a customer or technician profile (optional `STAFF_EMAIL_DOMAINS` restricts invites to company domains).
- Deactivated staff get `{ role: 'staff_inactive' }` claims and their refresh tokens are revoked; rules also require an active `staff/{uid}` record for every staff permission, so access ends immediately.
- After signup, the client must call `user.getIdToken(true)` once claims are synced (poll `getIdTokenResult()` for up to ~10 s).

## Collections

| Path | Purpose | Client read | Client write |
| --- | --- | --- | --- |
| `users/{uid}` | Profile: `role, email, displayName, phone, zip, skills[], radiusMiles, bio, createdAt` | owner, staff | owner create (self-serve roles only); owner update (not protected fields) |
| `users/{uid}/savedJobs/{jobId}` | `{ jobId, title, sourceName, savedAt }` | owner | owner |
| `users/{uid}/tracker/{id}` | Tech's private application tracker across all platforms: `{ jobId?, title, sourceId, sourceName, url?, status: 'interested'|'registering'|'applied'|'interviewing'|'won'|'lost'|'withdrawn', notes, calc?: {calculator result}, followUpAt?, createdAt, updatedAt }` | owner | owner (free plan: 10 items — enforced in UI; Pro unlimited) |
| `users/{uid}/launchpad/{sourceId}` | Onboarding progress per platform: `{ sourceId, stepsDone: [index], status: 'not_started'|'in_progress'|'approved'|'blocked', notes, updatedAt }` | owner | owner |
| `users/{uid}/alerts/{id}` | Saved search: `{ name, query: <filters.js query>, active, channel: 'in_app'|'email', createdAt }` | owner | owner |
| `users/{uid}/notifications/{id}` | `{ type, title, body, jobId?, url?, read, createdAt }` | owner | owner may set `read` only (server creates) |
| `jobs/{jobId}` | Normalized jobs (aggregated + Leta + client-posted). Extra fields: `clientId` (client posts), `applicantCount`, `ingest{}`, `moderation{ by, at, reason }`, `import{}` | public when `status=='open' && visibility=='public'`; owner (`clientId`) any status; staff (`jobs.moderate`/`jobs.publish`/`dispatch.manage`) | **none** — via callables |
| `applications/{id}` | `{ jobId, jobTitle, techId, techName, clientId, note, rate, availability, status: 'submitted'|'shortlisted'|'hired'|'declined'|'withdrawn', createdAt, updatedAt }` | tech (own), client (`clientId`), staff `applications.manage` | **none** — via callables |
| `entitlements/{uid}` | `{ plan: 'free'|'pro'|'business'|'bid_desk', status, currentPeriodEnd, stripeCustomerId, verified, addOns: [{ plan, until, jobId? }] }` | owner, staff `billing.view` | none (Stripe webhook) |
| `support_tickets/{id}` | `{ requesterId, requesterRole, requesterEmail, subject, body, category: 'account'|'billing'|'job'|'technical'|'compliance'|'other', jobId?, status: 'open'|'pending'|'resolved', priority: 'low'|'normal'|'high', assigneeId?, createdAt, updatedAt }` | requester, staff `support.handle` | requester create; staff update |
| `support_tickets/{id}/messages/{mid}` | `{ senderId, senderRole: 'requester'|'staff', body, createdAt }` | requester, staff | requester or staff create (`senderId == uid`) |
| `staff/{uid}` | `{ uid, email, name, title, active, invitedBy, createdAt, updatedAt }` | any active staff | none (callables) |
| `audit_log/{id}` | `{ actorId, actorTitle, action, target, details, at }` | staff `audit.read` | none (server) |
| `technician_applications/{id}` | Existing Leta-network applications (from `/tech-onboarding.html`) + `review{ status, by, at, notes }` | staff `techs.vet` | staff `techs.vet` update |
| `ingest_runs/{runId}`, `sources_health/{sourceId}`, `ingest_state/{sourceId}` | Aggregator telemetry | staff `sources.manage` | none (aggregator) |
| `config/aggregator` | Connector settings editable by staff (board tokens, feeds, enabled flags) | staff `sources.manage` | staff `sources.manage` |
| `stats/public` | `{ openJobs, byGroup: {}, sources, updatedAt }` | public | none (aggregator) |
| `stripe_events/{eventId}` | Processed Stripe webhook ids (idempotency) | none | none (server) |
| `tickets`, `offers`, `live_sessions`, `escalations` | Existing mobile-app collections (unchanged; staff with `dispatch.manage` treated as admin) | — | — |

### Required composite indexes (see `firestore.indexes.json`)
- `jobs`: `status ASC, visibility ASC, postedAt DESC` (public board)
- `jobs`: `clientId ASC, postedAt DESC` (client's jobs)
- `jobs`: `status ASC, postedAt DESC` (staff moderation queue)
- `applications`: `clientId ASC, createdAt DESC`; `techId ASC, createdAt DESC`; `jobId ASC, createdAt DESC`
- `support_tickets`: `requesterId ASC, createdAt DESC`; `status ASC, updatedAt DESC`
- collection group `alerts`: `active ASC` (aggregator alert matching)

## Callable Cloud Functions (`httpsCallable(getFunctions(app, 'us-east1'), name)`)

Errors use standard `HttpsError` codes (`unauthenticated`, `permission-denied`, `invalid-argument`, `failed-precondition`, `resource-exhausted`, `not-found`).

| Name | Who | Input | Output |
| --- | --- | --- | --- |
| `clientSaveJobs` | `customer` (or staff) | `{ jobs: [draftJob], publish: boolean }` (≤ 25 per call; Business ≤ 500) | `{ saved: [{ id, status }], errors: [{ index, message }] }` — server re-normalizes with `createJob`, sets `clientId`, `sourceId: 'leta-client'`, status `draft` or `pending_review`; enforces active-job limit |
| `clientJobAction` | job owner | `{ id, action: 'publish'|'close'|'reopen'|'delete' }` | `{ id, status }` (`delete` only for drafts) |
| `applyToJob` | `field_tech` | `{ jobId, note?, rate?, availability? }` | `{ applicationId }` — job must be `open` with `applyMode: 'leta'`; one application per tech per job |
| `updateApplication` | client owner / staff / tech (withdraw) | `{ applicationId, status }` | `{ applicationId, status }` |
| `staffModerateJob` | `jobs.moderate` | `{ id, action: 'approve'|'reject'|'close'|'feature'|'unfeature', reason? }` | `{ id, status, featured }` |
| `staffPublishJob` | `jobs.publish` | `{ job }` | `{ id }` — created as `sourceId: 'leta'`, `status: 'open'` |
| `staffInvite` | `staff.manage` | `{ email, name, title }` | `{ uid, created }` — then the console calls `sendPasswordResetEmail(auth, email)` so the invitee sets a password |
| `staffUpdate` | `staff.manage` | `{ uid, title?, active? }` | `{ uid, title, active }` — cannot remove the last active founder; revokes refresh tokens on change |
| `createCheckoutSession` | signed in | `{ planId, jobId? }` (`planId` ∈ `CHECKOUT_PLAN_IDS`; `jobId` required for `client_boost`) | `{ url }` — redirect to Stripe Checkout; returns `failed-precondition` if Stripe isn't configured |
| `createBillingPortalSession` | signed in with a Stripe customer | `{}` | `{ url }` |

Existing callables kept: `createPaymentIntent`, `acceptOffer`, `createLiveSession`, `joinLiveSession`, `createTicketChannelCall`, `joinTicketChannelCall`, `openclawOpsDigest`, `letaAgentChat`.
Removed (security): `onboardEmployee` (let any user self-promote to admin), `getWorkOrders` (mock data).

Scheduled: `platformHousekeeping` (daily 04:15 America/New_York) un-features expired boosts and closes jobs past `expiresAt`.

Server settings (`functions/.env`): `SITE_URL`, `AUTO_APPROVE_CLIENT_JOBS` (default `false` → client jobs wait in the moderation queue), `STAFF_EMAIL_DOMAINS`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_*` (see `functions/.env.example`).

Email: Firebase Extensions (incl. "Trigger Email") shut down on 2027-03-31, so nothing here depends on them. In-app notifications (`users/{uid}/notifications`) are the default channel; transactional email can be added by calling an email API (e.g. Resend) from a function.

## Tests
- `packages/core`: `npm test` (domain library).
- `functions`: `npm test` (pure business rules in `lib/platform/logic.js`).
- `tests/emulator`: `npm test` — starts the Firestore + Auth emulators and runs the security-rules suite (`rules.test.js`) and the callable handlers end-to-end (`handlers.test.js`). Needs Java 21+.

## Aggregator HTTP API (`services/aggregator`)
- `POST {aggregatorApiUrl}/v1/import/url` with `Authorization: Bearer <Firebase ID token>`, body `{ url }` → `{ drafts: [job], warnings: [] }`, or `422 { code: 'login_walled', sourceId, message }` for login-walled platforms (UI should switch to "paste the text").
- `aggregatorApiUrl` is configured in `website/assets/js/app-config.js`; empty until the service is deployed (UI hides URL import and offers paste/CSV/JSON).
