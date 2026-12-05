# Leta Cloud Functions

Node **22** · region `us-east1` · firebase-functions v2. Contract: [`docs/platform/data-model.md`](../docs/platform/data-model.md).

Shared rules (job schema, RBAC, pricing) come from [`packages/core`](../packages/core), vendored into `functions/vendor/core/` by the `firebase.json` predeploy hook (`scripts/functions/vendor-core.mjs`). Locally the code falls back to the monorepo copy.

## Jobs platform, staff & billing (`lib/platform/`)

| Function | Who | Purpose |
| --- | --- | --- |
| `clientSaveJobs` | client | Save/import drafts, submit for review (plan limits enforced) |
| `clientJobAction` | job owner | publish · close · reopen · delete draft |
| `applyToJob` | technician | Apply to a Leta-hosted job (one per job) |
| `updateApplication` | client / tech / staff | shortlist · hire · decline · withdraw |
| `staffModerateJob` | `jobs.moderate` | approve · reject · close · feature |
| `staffPublishJob` | `jobs.publish` | Publish a Leta-dispatched job |
| `staffInvite` / `staffUpdate` | `staff.manage` | Create staff accounts by title; change title / deactivate |
| `createCheckoutSession` / `createBillingPortalSession` | signed in | Stripe Checkout and Billing portal |
| `stripeWebhook` (HTTP) | Stripe | Subscriptions, boosts, Leta Verified → `entitlements/{uid}`; ticket payments |
| `syncUserRoleClaims` (trigger) | — | `users.role` → claims for self-serve roles only |
| `platformHousekeeping` (daily) | — | Expire boosts, close expired jobs |

## Mobile app & assistant

| Function | Purpose |
| --- | --- |
| `createPaymentIntent` | Stripe PaymentIntent for a ticket |
| `acceptOffer` | Field tech accepts an offer → assigns ticket |
| `createLiveSession` / `joinLiveSession` | Leta Live escalation |
| `createTicketChannelCall` / `joinTicketChannelCall` | Partner ↔ tech call |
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
| `POST /webhooks/mercury` | Mercury banking webhook |

Removed for security: `onboardEmployee` (self-promotion to admin) and `getWorkOrders` (mock data).

## Setup

```bash
cd functions
cp .env.example .env        # Stripe keys + price IDs, SITE_URL, AUTO_APPROVE_CLIENT_JOBS, STAFF_EMAIL_DOMAINS…
npm install
npm test                    # business-rule unit tests
cd .. && npm run firebase -- deploy --only firestore,storage,functions
npm run firebase -- functions:artifacts:setpolicy   # keep Artifact Registry under the free 0.5 GB
```

Cost guardrails are set in `index.js` (`memory: 512MiB`, `cpu: 'gcf_gen1'`, `maxInstances: 10`).

## Tests on emulators

```bash
npm run install:emulator-tests   # once (from repo root)
npm run test:emulator            # Firestore + Storage rules, callable handlers (Java 21+)
```
