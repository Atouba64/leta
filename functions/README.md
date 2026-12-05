# Leta Cloud Functions

Node **22** · region `us-east1` · firebase-functions v2. Contract: [`docs/platform/data-model.md`](../docs/platform/data-model.md).

Shared rules (job schema, RBAC, pricing) come from [`packages/core`](../packages/core) through [`lib/core.js`](lib/core.js), which resolves them in this order:

1. **`../packages/core/src`** whenever it exists — i.e. always in a repo checkout (unit tests, emulators, `firebase emulators:start`). Local runs use the current core source, including uncommitted edits to `packages/core`; a `functions/vendor/core/` left behind by an earlier deploy is ignored.
2. **`functions/vendor/core/`** otherwise — i.e. in the deployed bundle, which uploads only `functions/`. The `firebase.json` predeploy hook (`scripts/functions/vendor-core.mjs`, also `npm run vendor-core`) re-copies it from `packages/core/src` before every deploy.

## Jobs platform, staff & billing (`lib/platform/`)

| Function | Who | Purpose |
| --- | --- | --- |
| `clientSaveJobs` | client, or active staff with `jobs.publish` | Save/import drafts, submit for review (plan limits enforced; one transaction) |
| `clientJobAction` | job owner (client, or active staff poster) | publish · close · reopen · delete draft |
| `applyToJob` | technician | Apply to a Leta-hosted job (one per job) |
| `updateApplication` | client / tech / staff | shortlist · hire · decline · withdraw |
| `staffModerateJob` | `jobs.moderate` | approve · reject · close · feature |
| `staffPublishJob` | `jobs.publish` | Publish a Leta-dispatched job |
| `staffInvite` / `staffUpdate` | `staff.manage` | Create staff accounts by title (existing staff → `already-exists`; a pre-existing non-staff Auth account has its credentials wiped first); change title / deactivate |
| `createCheckoutSession` / `createBillingPortalSession` | signed in | Stripe Checkout and Billing portal |
| `stripeWebhook` (HTTP) | Stripe | Subscriptions (plan from the price ID), boosts, Leta Verified → `entitlements/{uid}`; ticket payments |
| `syncUserRoleClaims` (trigger) | — | `users.role` → claims for self-serve roles only |
| `platformHousekeeping` (daily) | — | Un-feature expired boosts; close expired jobs (pausing any running boost); retry / re-sweep account deletions and purge expired retained data |

Suspended accounts (`users.accountStatus == 'suspended'`) are refused by `clientSaveJobs`, `clientJobAction`, `applyToJob`, `updateApplication`, `acceptOffer`, `createLiveSession`, `joinLiveSession` and `createTicketChannelCall`. Boost timing (paid days count only while the job is `open`): [data-model.md → Boosts](../docs/platform/data-model.md#boosts). Inputs, outputs and error codes: [data-model.md → Callables](../docs/platform/data-model.md#callable-cloud-functions-httpscallablegetfunctionsapp-us-east1-name).

## Mobile app (`lib/platform/accountDeletion.js`, `devices.js`, `push.js`)

| Function | Who | Purpose |
| --- | --- | --- |
| `deleteMyAccount` | signed in, not staff, signed in within 5 min | Store-required account deletion (immediate; Stripe cancelled without proration; retention per `/delete-account.html`). Same code: `scripts/staff/delete-account.mjs` for requests by email |
| `registerDevice` / `unregisterDevice` | signed in | FCM token per device (`users/{uid}/devices`); a token lives under one user only; ≤ 10 devices |
| `onNotificationCreated` (trigger) | — | Push every new `users/{uid}/notifications` doc via FCM HTTP v1 (default service account; respects `notificationPrefs`; prunes dead tokens) |
| `onSupportMessageCreated` (trigger) | — | Staff reply on a support ticket → `support.reply` notification to the requester |

Notification fields, push payload, devices and deletion details: [data-model.md](../docs/platform/data-model.md#notifications--push). Push needs the **Firebase Cloud Messaging API (V1)** enabled on the project; no new secret or env var.

## Legacy mobile app & assistant

| Function | Purpose |
| --- | --- |
| `createPaymentIntent` | Stripe PaymentIntent for a ticket |
| `acceptOffer` | Field tech accepts their own pending, unexpired offer → assigns ticket, expires sibling offers (one transaction). Offers without `expiresAt` count as expired |
| `createLiveSession` / `joinLiveSession` | Leta Live escalation: the assigned tech (or ops) opens an overwatch session; a Leta Verified remote expert claims it once (the only way `ticket.remoteTechId` is set) |
| `createTicketChannelCall` / `joinTicketChannelCall` | Partner ↔ tech call (partners need a non-empty `tenantId` claim) |
| `openclawOpsDigest` | Staff-only ops draft (`OPENCLAW_OPS_ENABLED`) |
| `letaAgentChat` | AI assistant (`LETA_AGENT_ENABLED`) |

## HTTP (`api`)

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Health check |
| `POST /tech/onboard` | Technician network application form (whitelisted fields, rate-limited) |
| `POST /agent/chat` | Website AI widget |
| `POST /agent/human-chat/send`, `GET /agent/human-chat/sync` | Freshchat bridge |
| `POST /ops-tracker/save` | Ops tracker commit (disabled unless `OPS_TRACKER_PIN_HASH` is set) |
| `POST /webhooks/mercury` | Mercury banking webhook — signature-verified, see below (stores events only; no processing yet) |

Removed for security: `onboardEmployee` (self-promotion to admin) and `getWorkOrders` (mock data).

### Mercury webhook

`POST /api/webhooks/mercury` fails closed:

- **503** until `MERCURY_WEBHOOK_SECRET` is set.
- **401** unless the request carries a valid HMAC-SHA256 signature over the **raw** request bytes, keyed with the secret as UTF-8 (`lib/mercuryClient.js` `validateMercuryWebhook`). Header `Mercury-Signature` (or `x-mercury-signature`), in either form:
  - `t=<unix seconds>,v1=<hex>` — HMAC over `${t}.${rawBody}`; `t` must be within 5 minutes of now;
  - `<hex>` or `sha256=<hex>` — HMAC over the raw body.
- **413** above 256 KB; **400** for invalid JSON or an event `id` not matching `^[A-Za-z0-9_-]{1,128}$`.
- Verified events are stored once in `mercury_webhooks/{id}`; a redelivery is acknowledged without overwriting.

The header format isn't documented in this repo: **check it against Mercury's webhook docs before turning the webhook on**, and adjust the validator if it differs.

## Setup

```bash
cd functions
cp .env.example .env        # Stripe keys + price IDs, SITE_URL, AUTO_APPROVE_CLIENT_JOBS, STAFF_EMAIL_DOMAINS…
npm install                 # same as `npm run install:functions` from the repo root
npm test                    # business-rule unit tests (logic + mobile payloads/deletion plans)
cd .. && npm run firebase -- deploy --only firestore,storage,functions
npm run firebase -- functions:artifacts:setpolicy   # keep Artifact Registry under the free 0.5 GB
```

In production, set **every** subscription price ID (`STRIPE_PRICE_TECH_PRO_MONTHLY`, `STRIPE_PRICE_TECH_PRO_YEARLY`, `STRIPE_PRICE_CLIENT_BUSINESS_MONTHLY`, `STRIPE_PRICE_BID_DESK_MONTHLY`): the webhook maps a subscription's current price to its plan with them, and drops a subscription whose price isn't mapped. Don't replace a price ID while subscribers are still billed at the old price — move them to the new price in Stripe first.

Cost guardrails are set in `index.js` (`memory: 512MiB`, `cpu: 'gcf_gen1'`, `maxInstances: 10`).

## Tests on emulators

```bash
npm run install:functions        # once (from repo root) — provides the firebase CLI the tests run
npm run install:emulator-tests   # once (from repo root)
npm run test:emulator            # Firestore + Storage rules, platform + legacy callables, account deletion, devices, push (FCM mocked), ops scripts, Mercury webhook (Java 21+)
```
