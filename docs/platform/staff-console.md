# Staff console (Leta Ops)

Internal console at **`/staff/`**, separate from the client and technician portals. What a staff member sees depends on the **title** their account was created with.

## Titles → permissions

Source of truth: [`packages/core/src/rbac.js`](../../packages/core/src/rbac.js).

| Title | Permissions |
| --- | --- |
| Founder / CEO (`founder`) | everything |
| Operations Manager (`ops_manager`) | dashboard, jobs.moderate, jobs.publish, sources.manage, applications.manage, techs.vet, clients.manage, support.handle, dispatch.manage, billing.view, audit.read, compliance.review |
| Dispatcher (`dispatcher`) | dashboard, jobs.publish, applications.manage, dispatch.manage, support.handle |
| Sourcing Analyst (`sourcing_analyst`) | dashboard, jobs.moderate, sources.manage, compliance.review |
| Technician Success (`tech_success`) | dashboard, techs.vet, applications.manage, support.handle |
| Customer Success (`customer_success`) | dashboard, clients.manage, jobs.moderate, support.handle, billing.view |
| Remote Support Specialist (`remote_support`) | dashboard, support.handle, dispatch.manage |
| Finance & Billing (`finance`) | dashboard, billing.view, billing.manage, audit.read |
| Compliance & QA (`compliance_qa`) | dashboard, compliance.review, audit.read, techs.vet, jobs.moderate |

Modules (sidebar) map 1:1 to permissions (`CONSOLE_MODULES`): Overview, Job moderation, Publish a job, Dispatch board, Applications, Technician vetting, Clients, Support inbox, Sources & ingest, Billing, Compliance, Staff & titles, Audit log.

## How access is enforced

1. **Claims:** Cloud Functions set `{ role: 'staff', staffTitle, perms }` on the Auth account. Users can't set claims.
2. **Staff record:** `staff/{uid}` must exist with `active: true`. Firestore rules check both the claim and the record on every staff read/write, so deactivation is immediate.
3. **Callables** re-check the permission and the active record (`requireStaff`). Staff posting through the client callables (`clientSaveJobs`, `clientJobAction`: no customer role needed, 500-row batches, no active-job limit) also needs `jobs.publish` **and** an active `staff/{uid}` record, so a deactivated staffer's stale token is refused.
4. **The console** hides modules the user can't use (UX only; rules are the real gate).
5. **Audit trail** — see [What is audited](#what-is-audited). Not every staff change writes `audit_log`.

Separation: a staff account can't also be a client or technician account. `staffInvite` refuses emails that already have a customer/technician profile; use a work email (set `STAFF_EMAIL_DOMAINS=leta.repair` to enforce company domains).

Staff-only notes never live on documents the subject can read: notes about a user go to `staff_notes/{uid}` (`accountNotes`, `flags` for `clients.manage`; `vettingNotes` for `techs.vet`), and support notes go to `support_tickets/{id}/internal/notes`. Suspending an account sets `users/{uid}.accountStatus = 'suspended'` (`clients.manage`); `isActive` is the mobile app's field-tech online toggle, not an account status. Contract: [data-model.md](data-model.md).

## What is audited

**Written to `audit_log`** (`{ actorId, actorTitle, action, target, details, at }`, server-side, staff can't forge or edit it): every action that goes through a Cloud Function — `staffModerateJob` (`job.approve` / `reject` / `close` / `feature` / `unfeature`), `staffPublishJob` (`job.publish`), `staffInvite` (`staff.invite`), `staffUpdate` (`staff.update`), `updateApplication` by staff (`application.update`) — and the founder bootstrap script (`staff.bootstrap`).

**Not written to `audit_log`:** writes the console makes straight to Firestore under per-permission rules. `audit_log` is `allow write: if false` and no trigger mirrors these yet. What they record instead:

| Direct write (permission) | Who-did-it record |
| --- | --- |
| `staff_notes/{uid}` (`clients.manage`, `techs.vet`) | `updatedBy` + `updatedAt` — **enforced by the rules** (`updatedBy` must be the writer) |
| `support_tickets/{id}/internal/notes` (`support.handle`, `compliance.review`) | `updatedBy` + `updatedAt` — **enforced by the rules** |
| Staff replies `support_tickets/{id}/messages` (`support.handle`) | `senderId` — **enforced by the rules** |
| `users/{uid}.verified` / `vetting` (`techs.vet`) | `vetting.reviewedBy` / `reviewedAt` — written by the console, not enforced by the rules |
| `technician_applications/{id}.review` / `status` (`techs.vet`) | `review.by` / `review.at` — written by the console, not enforced |
| `config/aggregator` (`sources.manage`) | `updatedBy` + `updatedAt` — written by the console, not enforced |
| `users/{uid}.accountStatus` (`clients.manage`) | `updatedAt` only |
| `support_tickets/{id}` `status` / `priority` / `assigneeId` / `assigneeName` (`support.handle`) | `updatedAt` only |

Each record keeps only the latest change, not a history. If Compliance & QA needs a full trail of badge grants, suspensions or source changes, add an audit trigger that knows the caller (e.g. `onDocumentUpdatedWithAuthContext` on these paths, writing the changed keys to `audit_log`) or move the writes behind callables that call `audit()`.

## First-time setup (founder)

```bash
# Once, with a Google account that has access to the Firebase project:
gcloud auth application-default login
node scripts/staff/bootstrap-founder.mjs --email you@leta.repair --name "Your Name"
```

The script creates (or reuses) the account, makes it `founder`, writes `staff/{uid}`, and prints a one-time password-setup link. Then sign in at `https://leta.repair/staff/`.

> **Warning — pre-existing accounts.** If an Auth account already exists for that email, the script currently reuses it **without** resetting its password, linked sign-in providers or second factors (unlike `staffInvite`). Whoever registered it could then sign in as the founder. Unless you created that account yourself, delete it first (Firebase console → Authentication) so the script creates a fresh one. Follow-up for the script owner: call the exported `resetForeignCredentials` helper from `functions/lib/platform/handlers.js` in the existing-account branch when no `staff/{uid}` record exists.

## Inviting staff

Staff & titles → **Invite**: name, work email, title. The title list only offers titles whose permissions are a subset of yours (`canAssignTitle`). The console calls `staffInvite`, then sends a password-setup email (`sendPasswordResetEmail`). Changing a title or deactivating uses `staffUpdate` (refresh tokens are revoked; Leta always keeps at least one active founder; you can't change your own access).

- **Already staff:** inviting an email that already has a `staff/{uid}` record (active or deactivated, including your own) fails with `already-exists` — "That email is already a Leta staff account. Change its title or status in Staff & titles instead." Use `staffUpdate` for those.
- **Existing non-staff account:** if an Auth account exists for the email but Leta didn't create it (and it has no client/technician profile), `staffInvite` takes it over: random password, non-password providers unlinked, MFA cleared, email marked unverified, sessions revoked. It returns `{ created: false }` — which therefore always means "existing account taken over", never "title updated". The password-setup email is the only way in for such an invitee.

## Legacy accounts

The old `onboardEmployee` callable let any signed-in user make themselves `admin`, and the old rules let users write their own `role`. Both are removed. Legacy `admin`/`employee`/`support` roles now grant **nothing**; re-create real staff with the bootstrap script and invites. The `leta_employees` collection is kept read-only for reference.
