# Leta

**Leta** ([leta.repair](https://leta.repair)) is the home base for IT field technicians and the companies that hire them. Headquartered in **Lynchburg, Virginia**, serving Virginia, Maryland, DC and Georgia.

- **For technicians:** one feed of IT field work (gigs, contracts, bids and jobs) gathered from official public sources and Leta's own clients. Apply in one tap when the job is on Leta; otherwise Leta walks you step by step to the platform that posted it. A **Launchpad** guides you through joining closed platforms (Field Nation, WorkMarket, FieldEngineer…), and the **Paste-a-Ticket calculator** tells you whether a ticket is worth taking.
- **For clients:** post jobs in minutes or **import** them from other platforms (paste, CSV, JSON or a public link), review applicants, or let Leta dispatch a vetted technician on demand.
- **For the Leta team:** a separate **staff console** whose tools depend on each person's job title.
- **On-demand IT service delivery** continues through the mobile app (dispatch, onsite execution, Leta Live remote escalation, payouts).

**Repository:** [github.com/Atouba64/leta](https://github.com/Atouba64/leta)

## Quick start

```bash
# Node 22+
npm run install:functions        # Cloud Functions deps (firebase-functions/admin) + the firebase CLI used by tests and deploys
npm run install:emulator-tests   # emulator test deps (tests/emulator)
npm run dev                      # build the site and serve http://localhost:5173
npm test                         # core library + Cloud Functions + aggregator unit tests (needs install:functions)
npm run test:emulator            # rules + callables on Firebase emulators (Java 21+; needs both installs above)
```

`packages/core` and `services/aggregator` have no dependencies, so `npm run test:core` and `npm run test:aggregator` work without any install.

| Task | Command |
| --- | --- |
| Install Cloud Functions deps (needed for tests, emulators, deploys) | `npm run install:functions` |
| Build the site (partials + core copy) | `npm run site:build` |
| Check generated files are current (CI) | `npm run site:check` |
| Rebuild the source registry from research data | `npm run registry:build` |
| Create the first founder staff account (read [staff-console.md](docs/platform/staff-console.md#first-time-setup-founder) first) | `npm run staff:bootstrap -- --email you@leta.repair --name "Your Name"` |
| Deploy Firestore/Storage rules + functions | `npm run firebase -- deploy --only firestore,storage,functions` |
| Mobile app | `npm run install:app && npm start` |

## Platform documentation

Start with **[docs/platform/architecture.md](docs/platform/architecture.md)**.

| Topic | Doc |
| --- | --- |
| Architecture, data flow, repo map | [architecture.md](docs/platform/architecture.md) |
| Firestore collections, rules, callables | [data-model.md](docs/platform/data-model.md) |
| Staff console & titles (RBAC) | [staff-console.md](docs/platform/staff-console.md) |
| What we aggregate and why (compliance) | [aggregation-policy.md](docs/platform/aggregation-policy.md) |
| Aggregator service | [aggregator-service.md](docs/platform/aggregator-service.md) |
| Infrastructure & costs | [infrastructure.md](docs/platform/infrastructure.md) · [cost research](docs/research/infrastructure-costs-2026-12.md) |
| CI/CD & DevSecOps | [ci-cd.md](docs/platform/ci-cd.md) |
| Local Kubernetes lab | [local-kubernetes.md](docs/platform/local-kubernetes.md) |
| Operations runbook | [runbook.md](docs/platform/runbook.md) |
| Design system | [website/STYLEGUIDE.md](website/STYLEGUIDE.md) |
| Monetization | [monetization/](monetization/README.md) |
| Source research | [commercial](docs/research/sources-commercial.md) · [government](docs/research/sources-government.md) |

## Repository layout

| Path | What |
| --- | --- |
| [`website/`](website/) | Static site: marketing pages, jobs board, Launchpad, calculator, tech & client portals, staff console |
| [`packages/core/`](packages/core/) | Shared domain library (job schema, filters, registry, calculator, importers, RBAC, pricing) — used by browser, functions and aggregator |
| [`functions/`](functions/) | Firebase Cloud Functions (Node 22): jobs platform, staff, billing, Stripe webhook, mobile-app callables, Leta AI |
| [`services/aggregator/`](services/aggregator/) | Ingest job + URL-import API (container) |
| [`infra/`](infra/) | Infrastructure as code (GCP production, Azure lab), Helm chart |
| [`.github/workflows/`](.github/workflows/) | CI/CD and security scanning |
| [`tests/emulator/`](tests/emulator/) | Security-rules and handler tests on Firebase emulators |
| [`monetization/`](monetization/) | Revenue streams, pricing, unit economics |
| [`app/`](app/README.md) | React Native + Expo mobile app (on-demand service delivery) |
| [`openclaw/`](openclaw/README.md) | Leta AI assistant gateway |

## Business & operations handbook

| Area | Path |
| --- | --- |
| Business plan | [`01-business-plan/`](01-business-plan/) |
| App documentation | [`02-app-documentation/`](02-app-documentation/) |
| Research & ideas | [`03-research-and-ideas/`](03-research-and-ideas/) |
| Legal & compliance | [`04-legal-and-compliance/`](04-legal-and-compliance/) *(outline only — engage counsel before use)* |
| Marketing & sales | [`05-marketing-and-sales/`](05-marketing-and-sales/) |
| Partner operations | [`06-partner-operations/`](06-partner-operations/) |
| Partner accounts | [`07-partner-accounts/`](07-partner-accounts/) |
| Brand assets | [`brand/`](brand/) |
| Strategic architecture (long-form) | [`docs/`](docs/) |

## Leta AI

One assistant for staff, techs, visitors and messaging apps: OpenClaw gateway + Cloud Function bridge. Website widget → `POST /api/agent/chat`; signed-in users → callable `letaAgentChat` (ops context only for Leta staff accounts). Enable with `LETA_AGENT_ENABLED=true` in `functions/.env`. See [`openclaw/README.md`](openclaw/README.md).

## Security notes

- Report vulnerabilities privately to the maintainer (don't open public issues).
- Secrets live in `functions/.env` / Secret Manager / GitHub OIDC — never in the repo. The Firebase **web** config in `website/` is public by design; access is enforced by `firestore.rules` and `storage.rules` (tested in `tests/emulator`).
- This repository is **public**. Keep internal data (ops tracker exports, PINs, customer details) out of it.

## Maintainer

[@Atouba64](https://github.com/Atouba64)

## License

No `LICENSE` file is committed yet. Add one before redistributing code or inviting contributions you intend to treat as open source.
