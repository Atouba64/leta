# Firestore schema — Leta

> **Current contract:** [`platform/data-model.md`](platform/data-model.md) (jobs board, applications, entitlements, staff, support — and the **access model** for the mobile-app collections below, incl. which app flows stay denied) and [`../firestore.rules`](../firestore.rules) / [`../storage.rules`](../storage.rules). This page documents the mobile-app fields. The `admin` role is retired — Leta staff now use `role: staff` with title-based permissions ([`platform/staff-console.md`](platform/staff-console.md)); ops staff with `dispatch.manage` stand in for the old admin on these collections.

Logical model aligned with [`../02-app-documentation/system-architecture.md`](../02-app-documentation/system-architecture.md).

## `users/{uid}`

| Field | Type | Notes |
|-------|------|--------|
| `email` | string | |
| `displayName` | string | |
| `role` | string | `customer` \| `field_tech` \| `remote_tech` \| `partner_dispatcher` (self-serve, set once at signup). Legacy `admin` grants nothing |
| `phone` | string? | |
| `skills` | string[] | Field tech tags (denormalized from profile) |
| `techProfile` | map? | Marketplace profile — see below |
| `location` | map | `{ lat, lng, updatedAt }` for dispatch |
| `isActive` | boolean | Field tech online toggle (owner-writable). **Not** an account status — suspension is `accountStatus` |
| `accountStatus` | string? | `active` \| `suspended` — set only by `clients.manage` staff; suspended techs can't accept offers or join sessions |
| `verified` | boolean? | Leta Verified — set only by `techs.vet` staff. Required for a `remote_tech` to see the escalation queue and join sessions |
| `rating` | number | Protected (owner can't write it; 5 or absent at signup) |
| `tenantId` | string? | Partner B2B scope: exactly `partner_<uid>` for a `partner_dispatcher` (set at signup, then protected), null otherwise. A partner doc with a missing/empty tenant gets no ticket, session or media access (fix with the Admin SDK) |
| `stripeConnectAccountId` | string? | Payouts (future) |
| `createdAt` | timestamp | |
| `updatedAt` | timestamp | |

### `techProfile` (field tech)

| Field | Type | Notes |
|-------|------|--------|
| `headline` | string | One-line title for partners |
| `bio` | string | Pitch / overview |
| `skillEntries` | array | `{ id, label, proficiency: learning \| comfortable \| expert }` |
| `highlightSkillIds` | string[] | Up to 5 featured skills |
| `travelRadiusMi` | number | Default max distance for offers |
| `minPayout` | number | USD floor for dispatch filters |
| `workPreferences` | string[] | e.g. break-fix, partner dispatch |
| `tier` | string | `Tier 1: Junior Tech` \| `Tier 2: Field Tech` \| `Tier 3: Senior Specialist` |

Auth **custom claims** mirror `role` and `tenantId` (Cloud Function `syncUserRoleClaims`). Storage rules and `joinTicketChannelCall` read the partner tenant from the claim.

Legacy staff-only fields `flags` / `accountNotes` moved to `staff_notes/{uid}` (staff-only); see [pending migrations](platform/data-model.md#pending-data-migrations-ops).

## `tickets/{ticketId}`

| Field | Type | Notes |
|-------|------|--------|
| `customerId` | string? | null on partner work orders |
| `assignedTechId` | string? | Set only by `acceptOffer` (server) |
| `remoteTechId` | string? | Overwatch expert — set only by `joinLiveSession` |
| `partnerId` | string? | Fulfillment partner (`tenantId` on dispatcher). Partner access needs a non-empty value equal to the caller's tenant |
| `sourceSystem` | string? | e.g. `servicechannel`, `fieldglass`, `corrigo`, `fieldnation` |
| `partnerDispatcherId` | string? | Who created the WO |
| `partnerWorkOrderId` | string? | Partner’s upstream ticket id |
| `contactPolicy` | string? | e.g. `poc_only` |
| `poc` | map? | `{ name, phone }` — not shown to other parties in v1 |
| `channelLocked` | boolean? | Prefer on-platform comms |
| `status` | string | See `TICKET_STATUS` in app. Starts `pending`. Customer may only cancel (from `pending`/`assigned`/`en_route`); partner dispatcher may only set `completed` or `cancelled`; a completed ticket can't be reopened by the tech |
| `title` | string | |
| `description` | string | |
| `issueType` | string | |
| `address` | map | `{ formatted, lat, lng }` |
| `urgency` | string | `asap` \| `scheduled` |
| `pricing` | map | `{ estimateMin, estimateMax, currency }` — display estimate only; no other keys allowed |
| `payment` | map | `{ intentId, status, paidAt }` — server-only after create (`{ status: 'unpaid' }` for customers, `{ status: 'partner_billed' }` for partners) |
| `photos` | string[] | Storage URLs — append-only (≤ 50) |
| `signatureUrl` | string? | Write-once, by the assigned tech |
| `payout` | number? | Set by `acceptOffer` from the offer (server) |
| `cancelledAt`, `cancelReason` | timestamp?, string? | Customer or partner cancel; the customer's `cancelReason` is limited to 500 chars |
| `rating`, `review`, `ratedAt` | number?, string?, timestamp? | Customer rates a completed ticket once: `rating` 1–5, `review` ≤ 2000 chars |
| `activeSessionId` | string? | Leta Live — set by `createLiveSession` / `createTicketChannelCall` |
| `createdAt` | timestamp | |
| `updatedAt` | timestamp | |

### Subcollection `tickets/{id}/events/{eventId}`

Append-only audit log: `type`, `actorId`, `payload`, `createdAt`. Ticket parties only; `actorId` must be the caller.

### Subcollection `tickets/{id}/messages/{messageId}`

Partner ↔ tech thread (and system lines). Fields: `senderId`, `senderRole`, `senderLabel`, `body`, `type` (`text` \| `system` \| `call_invite`), `sessionId?`, `createdAt`. Ticket parties only; `senderId` must be the caller; `body` ≤ 5000 chars.

## `offers/{offerId}`

| Field | Type | Notes |
|-------|------|--------|
| `ticketId` | string | |
| `techId` | string | |
| `status` | string | `pending` \| `accepted` \| `declined` \| `expired` |
| `payout` | number | Cents or dollars (document in code: dollars) |
| `distanceMi` | number | |
| `expiresAt` | timestamp | **Required** — `acceptOffer` treats a missing or invalid value as expired |
| `createdAt` | timestamp | |

Offers are created only by ops staff or backend code (a customer can't create them). The tech may read and decline (`status: 'declined'`, `declinedAt`) their own pending offers; acceptance goes through `acceptOffer`.

## `escalations/{id}`

Queue row when field tech requests overwatch (created by `createLiveSession`): `ticketId`, `sessionId`, `fieldTechId`, `remoteTechId` (null until an expert joins), `status` (`waiting` → `active` on join → `resolved` \| `closed`), `priority`, `createdAt`, `joinedAt?`. The `waiting` queue is readable by Leta Verified `remote_tech` accounts only.

## `live_sessions/{id}`

WebRTC signaling room; subcollection `signals` for SDP/ICE relay (participants only, append-only, `type` `offer` \| `answer` \| `ice`). `purpose`: `overwatch` \| `partner_voice`. Created only by callables. Overwatch sessions (`createLiveSession`): `ticketId`, `escalationId`, `fieldTechId`, `remoteTechId` (null until `joinLiveSession`), `status` (`waiting` → `active` → `ended`), `roomId`, `createdBy`, `createdAt`, `joinedAt?`. Partner voice sessions set `partnerId`, `partnerDispatcherId`, `fieldTechId`.

## Storage

`tickets/{ticketId}/…` — ticket media, parties only, new files only (no overwrite or delete). `signatures/{ticketId}/{file}` — close-out signature, write-once (assigned tech, customer or ops).
