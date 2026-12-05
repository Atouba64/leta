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
3. **Callables** re-check the permission and the active record (`requireStaff`).
4. **The console** hides modules the user can't use (UX only; rules are the real gate).
5. Every staff action that changes data writes `audit_log` (who, title, action, target, details, time).

Separation: a staff account can't also be a client or technician account. `staffInvite` refuses emails that already have a customer/technician profile; use a work email (set `STAFF_EMAIL_DOMAINS=leta.repair` to enforce company domains).

## First-time setup (founder)

```bash
# Once, with a Google account that has access to the Firebase project:
gcloud auth application-default login
node scripts/staff/bootstrap-founder.mjs --email you@leta.repair --name "Your Name"
```

The script creates (or reuses) the account, makes it `founder`, writes `staff/{uid}`, and prints a one-time password-setup link. Then sign in at `https://leta.repair/staff/`.

## Inviting staff

Staff & titles → **Invite**: name, work email, title. The title list only offers titles whose permissions are a subset of yours (`canAssignTitle`). The console calls `staffInvite`, then sends a password-setup email (`sendPasswordResetEmail`). Changing a title or deactivating uses `staffUpdate` (refresh tokens are revoked; Leta always keeps at least one active founder; you can't change your own access).

## Legacy accounts

The old `onboardEmployee` callable let any signed-in user make themselves `admin`, and the old rules let users write their own `role`. Both are removed. Legacy `admin`/`employee`/`support` roles now grant **nothing**; re-create real staff with the bootstrap script and invites. The `leta_employees` collection is kept read-only for reference.
