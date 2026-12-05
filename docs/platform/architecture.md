# Leta platform architecture

leta.repair is an **aggregator + launchpad for IT field-technician work** and the front door for Leta's **on-demand IT service delivery**. Five audiences, one codebase:

| Audience | Where | What they do |
| --- | --- | --- |
| Visitors | `/`, `/technicians.html`, `/clients.html`, `/government.html`, `/pricing.html`… | Learn, search jobs, open the calculator |
| Technicians (with or without a Leta contract) | `/jobs.html`, `/launchpad.html`, `/calculator.html`, `/app/tech/` | Browse one feed, apply in Leta or get guided to the source, onboard onto closed platforms, track everything |
| Clients | `/app/client/` | Post or import jobs, review applicants, boost, support |
| Leta staff | `/staff/` (separate console) | Moderate, dispatch, vet, support, sources, billing, staff — by job title |
| Field/remote techs, partners (mobile app) | `app/` (Expo) | On-demand tickets, Leta Live escalation (app unchanged; its Firestore/Storage access is now per ticket party — see [data-model.md](data-model.md#mobile-app-collections-legacy-app)) |

## System diagram

```mermaid
flowchart LR
  subgraph Browser["Browser (static site, PWA)"]
    W[Marketing pages] --- J[Jobs board / Launchpad / Calculator]
    J --- P[Tech & client portals]
    S[Staff console]
  end
  subgraph Core["packages/core (shared, zero-dep ESM)"]
    C1[Job schema · filters · taxonomy · pay]
    C2[Source registry · RBAC · pricing]
    C3[Calculator · ticket parser · importers]
  end
  subgraph Firebase["Firebase project leta-e7d8d (us-east1)"]
    A[Auth + custom claims]
    F[(Firestore + rules)]
    CF[Cloud Functions v2: callables · Stripe webhook · claims sync · housekeeping]
  end
  subgraph Agg["services/aggregator (container)"]
    I[Ingest job: SAM.gov · ATS boards · licensed APIs · RSS]
    U[HTTP API: /v1/import/url]
  end
  Stripe[(Stripe Checkout/Billing)]
  Sources[(Official APIs & public feeds)]

  Browser -- reads (rules) --> F
  Browser -- callables --> CF
  Browser -- Bearer ID token --> U
  CF --> F
  CF <--> Stripe
  I -- diff writes --> F
  I --> Sources
  U --> Sources
  Core -. vendored .-> Browser
  Core -. vendored .-> CF
  Core -. vendored .-> Agg
```

## Key decisions

| Decision | Why |
| --- | --- |
| **Static site + Firebase** (no SSR framework, no bundler) | Keeps hosting at $0, matches the existing site, fast on phones. Native ES modules; shared header/footer partials injected at build (`scripts/site/build.mjs`). |
| **One domain library (`packages/core`)** used by the browser, Cloud Functions and the aggregator | The same normalization, validation, filters, RBAC and pricing rules everywhere; unit-tested once. The browser copy (`website/assets/js/core`, from `npm run site:build`) and the functions copy (`functions/vendor/core`, from the predeploy hook) are generated and git-ignored — re-generate them after editing `packages/core` (`npm run site:check` does not detect a stale copy). Local functions runs and emulator tests load `packages/core/src` directly. |
| **Writes go through callables**; reads go straight to Firestore under rules | Clients can't forge job status, featured flags or applications; reads stay cheap and fast. A few staff-only fields (vetting, account status, staff notes, support triage, source config) are written directly under per-permission rules — see [staff-console.md](staff-console.md#what-is-audited). |
| **Staff RBAC by title → permission claims + active staff record** | Separate console, least privilege, immediate deactivation, audit log for callable actions. See [staff-console.md](staff-console.md). |
| **No scraping of login-walled platforms** — Launchpad + Paste-a-Ticket instead | Legal and partnership risk; see [aggregation-policy.md](aggregation-policy.md). |
| **Aggregator as a container** with diff-based writes | Runs on Cloud Run Jobs' free tier (production) or Azure Container Apps (lab); writes only changed jobs to stay inside Firestore's 20k writes/day free quota. |
| **Stripe Checkout + Billing portal**, entitlements written only by the webhook | No card data on Leta; plan state is tamper-proof. See [`monetization/`](../../monetization/README.md). |

## Data flow: a job's life

1. **Ingest:** the aggregator fetches an official feed → `createJob()` normalizes → `contentHash` compared with `ingest_state/{sourceId}` → only new/changed jobs are written to `jobs/{sourceId}__{id}` with `status: 'open'`. Jobs missing from the feed are closed.
2. **Client post/import:** the browser parses paste/CSV/JSON with core importers (or the aggregator's `/v1/import/url`), shows editable drafts, then `clientSaveJobs` re-normalizes server-side → `draft` or `pending_review`.
3. **Moderation:** staff with `jobs.moderate` approve → `open` (client notified). Approval is refused once the job's closing date (`expiresAt`) has passed. A paid boost counts down only while the job is `open` ([Boosts](data-model.md#boosts)).
4. **Discovery:** `/jobs.html` queries `status == 'open' && visibility == 'public'`, then filters/sorts in the browser with core `matchJob`/`sortJobs`.
5. **Apply:** Leta jobs → `applyToJob` (one application per tech per job; client notified). External jobs → guided steps → source site in a new tab; the tech's private tracker records it.
6. **Housekeeping:** daily function closes expired jobs (`closedReason: 'expired'`, pausing any running boost) and un-features expired boosts.

## Repository map

| Path | What |
| --- | --- |
| `website/` | The static site (Netlify today; see hosting note below) |
| `website/assets/css/leta.css`, `website/STYLEGUIDE.md` | Design system (tokens, components, light/dark) |
| `website/assets/js/` | Site + app modules (`firebase.js`, `session.js`, `stores.js`, `pages/*`) |
| `packages/core/` | Shared domain library + tests; `data/` = research source files |
| `functions/` | Cloud Functions (Node 22); `lib/platform/` = jobs, staff, billing |
| `services/aggregator/` | Ingest job + URL import API (container) |
| `infra/` | OpenTofu/Terraform (GCP prod, Azure lab), Bicep, Helm chart |
| `.github/workflows/` | CI (tests, security scans, SBOM, signing) and CD |
| `tests/emulator/` | Firestore rules + callable handler tests on the Firebase emulators |
| `monetization/` | Revenue streams, pricing, unit economics |
| `docs/platform/` | This documentation set; `docs/research/` = sourced research |
| `app/` | Expo mobile app (on-demand service delivery) |

## Hosting note (action needed)

Netlify's credit-based Free plan pauses **every site on the team** once 300 credits are used, and each production deploy costs 15 credits ([research §3.1](../research/infrastructure-costs-2026-12.md)). Check the team's plan in Netlify → Usage & billing. If it's credit-based, move the static site to **Cloudflare Workers static assets** (no deploy metering; needs DNS on Cloudflare) or **Firebase Hosting** (same project; DNS stays at the registrar). The site is plain static files, so either move is a config change; the build step is `npm run site:build`.

## Related docs

[data-model.md](data-model.md) · [staff-console.md](staff-console.md) · [aggregation-policy.md](aggregation-policy.md) · [infrastructure.md](infrastructure.md) · [ci-cd.md](ci-cd.md) · [aggregator-service.md](aggregator-service.md) · [local-kubernetes.md](local-kubernetes.md) · [runbook.md](runbook.md)
