# Leta native app: architecture (v1)

Status: **decided** on 2026-12-05. This covers the new app in `mobile/`. Android ships first on Google Play, and iOS follows from the same codebase.

This document is the source of truth for the implementation units. `RELEASE.md` covers building and publishing, and `STORE-LISTING.md` covers the Play listing and policy forms.

> **Scaffold notes (2026-12-05).** The scaffold in `mobile/` implements §4–§6 and §10 as written, with these deviations:
>
> **Toolchain and tests**
> - **TypeScript 6** no longer loads every `@types/*` package by default, so `tsconfig.json` adds `"types": ["node", "jest"]`. `@types/node` 24 is a dev dependency because `app.config.ts` uses `node:fs`.
> - **Typed routes** are generated headlessly by `npx expo customize tsconfig.json` (the `typegen` script). `typecheck` = `typegen && tsc --noEmit`. That command re-adds `expo-env.d.ts` to `mobile/.gitignore`, so a later `!expo-env.d.ts` line keeps it committed.
> - **Jest:** `modulePaths: ['<rootDir>/node_modules']` lets `../packages/core`, compiled by Babel, resolve `@babel/runtime`. `transformIgnorePatterns` mirrors jest-expo's list plus RNFB and FlashList.
> - **Testing Library:** `@testing-library/react-native` 14 renders asynchronously, so tests `await render(...)` / `await renderWithProviders(...)`.
> - **React Compiler lint rules:** don't write refs during render, and don't call `setState` synchronously in an effect. Shared hooks tag their state with the path or key it belongs to; follow the same pattern.
>
> **Native and config**
> - **Crashlytics Gradle settings** live in a `plugins.withId('com.google.firebase.crashlytics')` block at the end of `app/build.gradle`. RNFB applies the plugin after `android {}`, so the `firebaseCrashlytics {}` DSL isn't available inside `buildTypes.release`.
> - **iOS deployment target** is set with the top-level `ios.deploymentTarget: '16.4'`; the `expo-build-properties` key is deprecated in SDK 58.
> - **Firebase config:** emulator-target builds always use the committed demo configs (`demo-leta`), even when a real config is present. Only `EXPO_PUBLIC_FIREBASE_TARGET=production` uses `google-services.json` / `GoogleService-Info.plist`.
> - **Metro** runs on port **8099** (`npm start`, `npm run android`, `npm run ios`).
>
> **Code**
> - **`src/lib/env.ts`** holds `APP_VARIANT`, `FIREBASE_TARGET`, `APP_VERSION` and `APP_BUILD`, which breaks an import cycle between config and firebase. `@/lib/config` re-exports them.
>
> **Status**
> - **Firebase apps registered:** Android `repair.leta.app` (`1:977631910626:android:bfab40455e9ae285449cbb`), Android `repair.leta.app.dev` (`…:8704f158709d65a7449cbb`) and iOS `repair.leta.app` (`…:ios:6a3ef95c2e3cf10b449cbb`). See RELEASE.md §2 for what is still open.

---

## 1. Decisions

| Topic | Decision | Why |
|---|---|---|
| Location | New `mobile/` at the repo root. Legacy `app/` is frozen now and deleted once v1 is stable in production (§3.2). | The legacy app has a demo mode, client-trusted payments, broken WebRTC and no auth persistence. A rewrite is cheaper than a repair. |
| Platform | Expo SDK **58.1.1**, React Native **0.88.1**, React **19.3.0**, Hermes V1, New Architecture, React Compiler on, TypeScript **6.0** `strict`, Node **24.3+**. | The toolchain spike proved this stack: release AAB, targetSdk 36, 16 KB-aligned native libraries, release round trip to Firebase. |
| Android API levels | `minSdk 26`, `targetSdk 36`, `compileSdk 37` | targetSdk 36 is required by Play. minSdk 26 (Android 8) gives native notification channels and adaptive icons, and drops under 1% of devices. |
| App id | **`repair.leta.app`** (Android package and iOS bundle id). The dev variant is `repair.leta.app.dev`. | It reverses the domain Leta owns. `com.leta.app` is generic and may already be taken. The id can never change after the first upload. |
| Routing | **Expo Router 58**: file-based routes, typed routes, a Stack inside each tab, JS bottom tabs | Deep links and Android App Links come built in, and links are type-checked. |
| Firebase client | **`@react-native-firebase` 27.2.0**, modular API (`app`, `auth`, `firestore`, `functions`, `app-check`, `crashlytics`). It is wrapped in `@/lib/firebase`; nothing else imports it. | It gives an on-disk Firestore cache (offline use and fewer billed reads), App Check with Play Integrity, native auth persistence and Crashlytics. Builds happen locally or in CI, so the lack of Expo Go doesn't matter. If the scaffold gate fails, fall back to the Firebase JS SDK 13.4.0 behind the same wrapper (§6.1). |
| Offline | Firestore disk cache (50 MB). `expo-sqlite/kv-store` holds guest data, preferences and feed metadata. The core registry, Launchpad guides and calculator are bundled into the app. | Feed, Launchpad, calculator and tracker work offline, and writes are queued until the network returns. |
| Push | FCM HTTP v1, sent by Cloud Functions through `firebase-admin`. The device token comes from `expo-notifications` `getDevicePushTokenAsync()`, which returns an FCM token on Android. **No Expo push service and no Expo account.** | Google is the only vendor and no extra secret is needed: the Functions service account can already send. iOS later: APNs token → FCM token via RNFB messaging `setAPNSToken`. |
| Shared logic | `packages/core` is consumed live through Metro `watchFolders` and the alias `@leta/core`. Never use `website/assets/js/core`, which is a generated copy that drifts. | One source of truth. All 57 core tests pass on Hermes. Mobile CI runs on every core change. |
| Payments | v1 is **consumption-only**: no purchase UI, no prices, no Stripe SDK. Plan status is read from `entitlements/{uid}`. | Play explicitly allows this, so Play Billing isn't needed and there's no payment data in Data safety. Stripe PaymentSheet arrives in v1.1, only for physical on-demand service. |
| v1 roles | `field_tech` (technician) and `customer` (business hiring technicians) | Only these flows work end to end against the real backend today. Users with `remote_tech`, `partner_dispatcher`, `staff` or `staff_inactive` see a "use the web" screen; they can still delete their account. |
| On-demand service | **v1.1**, behind the `onDemand` flag. None of its code ships in v1. | No backend creates `offers`, the payment amount is trusted from the client, and staff dispatch is read-only. |
| Sign-in | Email and password only. Email verification is encouraged with a banner but not required. | Without Google sign-in, Apple's Sign in with Apple requirement doesn't apply. This matches the web. |
| Sample jobs | Never shown in the app | A store build must not show made-up listings. Empty and error states are honest. |
| Location and camera | Not used in v1 (no permissions). Users enter state and ZIP by hand. | Smaller permission and Data safety surface, and nothing to declare. |
| Crash reporting | Crashlytics on, with an opt-out in Settings. No Analytics SDK and no `AD_ID`. | Android vitals are the solo founder's early warning. |
| OTA updates | None in v1 (no `expo-updates`). A forced-update gate reads `config/mobile`. | No Expo account or update server is needed. Releases go through Play. |
| Builds and CI | Local Gradle plus GitHub Actions (`.github/workflows/mobile.yml`). EAS is optional and not used. | Costs nothing to run; proven in the spike. |
| Versioning | `mobile/version.json` holds `{version, build}`. `versionCode = major·1,000,000 + minor·10,000 + patch·100 + build` | Deterministic and always increasing, with no remote state. |
| Signing | An upload key generated locally and kept outside git (password manager, offline backup, GitHub secret). Play App Signing holds the app signing key. | Standard. If the upload key is lost, Google can reset it. |
| Testing | jest-expo and Testing Library for unit and component tests. Maestro smoke flows run against the Firebase emulator suite. | Cheap, local and deterministic. |

---

## 2. v1 scope

| Area | Guest | Technician | Client | Later |
|---|---|---|---|---|
| Jobs feed, filters, sort, job detail, share | yes | yes | detail only, from links | |
| Save jobs | on device | synced | – | |
| Apply in Leta (`applyToJob`) | sign-in prompt | yes | – | |
| Guided apply to external jobs (Launchpad steps, tracker log) | yes, on device | yes | – | |
| Saved searches and alert settings | sign-in prompt | yes | – | |
| Launchpad (technician and business guides, progress, notes) | on device | synced | – | |
| Paste-a-Ticket calculator (on device, offline) | yes | yes, plus save to tracker | – | Screenshot OCR (v1.1) |
| Tracker with local follow-up reminders | on device (migrated at sign-in) | yes | – | |
| Leta applications (withdraw) | – | yes | – | |
| My jobs: post, edit, publish, close, reopen, delete | – | – | yes | |
| Paste text → draft job | – | – | yes | CSV/JSON import (v1.1) |
| Applicants: shortlist, hire, decline, report | – | – | yes | |
| Inbox and push notifications | – | yes | yes | |
| Profile (technician adds city and certifications; client adds company) | – | yes | yes | Verification documents (v1.1) |
| Plan and verification status (read-only) | – | yes | yes | |
| Support tickets with message threads | – | yes | yes | |
| Delete account in the app | – | yes | yes | every role |
| On-demand tickets, offers, active job, Stripe service payments | – | – | – | v1.1 |
| Remote expert video, partner dispatch | – | – | – | v1.2 |
| Selling plans in the app | – | – | – | not planned (web only) |

Nothing half-built ships. Every v1.1 item is absent from the v1 binary, and the flag for it is `built: false` (§10).

---

## 3. Repository layout and ownership

```
mobile/
  app.config.ts  version.json  package.json  metro.config.js  babel.config.js  tsconfig.json
  eslint.config.js  jest.config.js  firebase.json (RNFB native settings)  plugins/  firebase/ (demo configs)
  assets/fonts/  assets/images/  store-assets/
  src/
    app/            Expo Router routes (layouts owned by the scaffold, leaf screens by units)
    lib/            firebase wrapper, session, routes, deeplinks, errors, format, links, net, storage, flags, crash, config
    data/           typed models, converters, Firestore hooks, jobs feed, user stores, callables, profile writes
    theme/          tokens, ThemeProvider (design-system unit)
    ui/             component kit (design-system unit)
    components/     AccountNotices, PlaceholderScreen (scaffold)
    features/<x>/   one folder per unit; public.ts is the only thing other features may import
    test-utils/     renderWithProviders
  jest/  e2e/ (Maestro + emulator seed)  scripts/ (version, CI checks, release build)
.github/workflows/mobile.yml
docs/mobile/{ARCHITECTURE,RELEASE,STORE-LISTING}.md
```

- `google-services.json`, `GoogleService-Info.plist`, keystores, `android/`, `ios/` and `dist*/` are gitignored. gitleaks blocks Google API keys outside `website/`.
- Import rules are enforced by ESLint:
  - `@react-native-firebase/*` may be imported only inside `src/lib/firebase`.
  - Code outside a feature may import from it only through `@/features/<x>/public`.

### 3.1 Parallel build plan

1. **Scaffold.** One agent creates everything shared:
   - config, the navigation shell and every layout, and a placeholder file for every route;
   - theme and a minimal UI kit;
   - Firebase wrapper, session, data layer, flags and deep links;
   - the test harness.
2. **Nine units in parallel**, each owning disjoint files: design system, auth, jobs, Launchpad and calculator, my work, notifications, client, account and support, quality/CI.
3. **Backend unit.** Runs in `functions/`, rules and `website/` after the current security-fix pass lands. The app degrades gracefully until its pieces are deployed.

### 3.2 Retiring the legacy `app/`

1. **Now:** freeze `app/`. No feature work, and no store submission from it. It was never published (its EAS projectId is a placeholder), so there is no listing to migrate.
2. **After v1 has been at 100% rollout for 2 weeks with ≥99% crash-free users,** one PR does all of the following:
   - tags the last commit `legacy-app-final`;
   - deletes `app/` and `EXPO_GO.md`;
   - removes the root scripts `start`, `start:go`, `start:dev`, `start:tunnel`, `ios`, `ios:device` and `install:app`;
   - removes `app/ios/` from `.gitignore`;
   - updates the root `package.json` description, README, `docs/` references, `sonar-project.properties` and `azure-pipelines.yml`, and any gitleaks or CI path filters that mention `app/`.
3. Nothing is ported from `app/` except ideas. On-demand v1.1 re-implements its data contracts: ticket shape, photo and signature paths, and messages.

---

## 4. Runtime stack

| Package | Version | Notes |
|---|---|---|
| expo / react-native / react | 58.1.1 / 0.88.1 / 19.3.0 | Hermes V1 (bytecode v99) |
| expo-router | ~58.0.34 | typed routes; JS `Tabs` |
| @react-native-firebase/{app,auth,firestore,functions,app-check,crashlytics} | 27.2.0 (exact) | modular API; iOS needs `useFrameworks: 'static'` |
| expo-notifications | ~58.1.11 | permission, channels, local reminders, device token, tap handling |
| expo-secure-store / expo-sqlite (kv-store) / expo-crypto | SDK 58 | device id; key-value storage; random ids |
| expo-web-browser / expo-clipboard / expo-haptics / expo-application / expo-device / expo-localization | SDK 58 | |
| @react-native-community/netinfo / datetimepicker, @shopify/flash-list v2, @expo/vector-icons | SDK-compatible | |
| jest-expo 58 / @testing-library/react-native 14 / eslint-config-expo 58 / Maestro | dev | |

Not included: Firebase JS SDK, Stripe, maps, WebRTC, WebView, analytics, ads, `expo-updates`, `expo-image-picker`, `expo-camera` and `expo-location`.

---

## 5. Navigation

Root Stack:
- `(tabs)` and `(auth)/*`
- `inbox`, `delete-account`, `update-required`
- `+native-intent`, which maps incoming URLs to routes

Tabs by role (`href: null` hides a tab):

| Tab | Guest | Technician | Client |
|---|---|---|---|
| Jobs `/jobs` | yes | yes | – |
| My work `/work` | – | yes | – |
| Launchpad `/launchpad` | yes | yes | – |
| Calculator `/calculator` | yes | yes | – |
| My jobs `/client` | – | – | yes |
| Applicants `/applicants` | – | – | yes |
| Account `/account` | yes | yes | yes |

Signed-in users see an inbox bell with an unread badge in each tab header.

The root `index` redirects by state:
- signed out or technician → `/jobs`
- client → `/client`
- no profile and no role → `/complete-profile`
- unsupported role → `/unsupported`
- below `minBuild` → `/update-required`

### Route map

| Path | Owner unit |
|---|---|
| `/sign-in`, `/sign-up`, `/forgot-password`, `/complete-profile`, `/unsupported`, `/delete-account` | auth |
| `/jobs`, `/jobs/filters`, `/jobs/[id]`, `/jobs/[id]/apply`, `/jobs/[id]/guided`, `/jobs/saved-searches`, `/jobs/saved-searches/[alertId]` | jobs |
| `/launchpad`, `/launchpad/[sourceId]`, `/calculator` | launchpad-calculator |
| `/work`, `/work/tracker`, `/work/tracker/[itemId]`, `/work/applications`, `/work/applications/[applicationId]`, `/work/saved` | work |
| `/inbox`, `/account/notifications` | notifications |
| `/client`, `/client/[jobId]`, `/client/edit/[jobId]`, `/client/import`, `/applicants`, `/applicants/[applicationId]` | client |
| `/account`, `/account/profile`, `/account/plan`, `/account/appearance`, `/account/about`, `/account/support`, `/account/support/new`, `/account/support/[ticketId]` | account-support |

### Deep links

- **Android App Links** (`autoVerify`, production variant only) cover `https://leta.repair/jobs*`, `/launchpad.html` and `/calculator.html`. This needs `website/.well-known/assetlinks.json` with the Play app-signing SHA-256. The custom scheme `leta://` is kept only because Expo Router needs one.
- **Mapping:**
  - `jobs.html#job=<id>` → `/jobs/<id>`
  - `jobs.html?<filters>` → `/jobs?<allow-listed params>`
  - `launchpad.html#<sourceId>` → `/launchpad/<id>`
  - `calculator.html?source=` → `/calculator?source=`
  - `/app/tech/#applications|tracker|profile` → the matching route
  - `/app/client/#applicants|jobs` → the matching route
  - anything else → `/`
- **Validation:** every incoming path, `next` parameter and notification route must pass `isAllowedAppPath()`, an allow-list of patterns with id regexes and per-route query keys. Opening a link never performs a mutation.

---

## 6. Data layer

### 6.1 Firebase wrapper

`@/lib/firebase` re-exports the modular functions the app uses:
- `collection, doc, query, where, orderBy, limit, getDoc, getDocs, getDocsFromCache, getDocsFromServer, onSnapshot, setDoc, updateDoc, addDoc, deleteDoc, writeBatch, serverTimestamp, Timestamp`
- typed `callFn(name, data)` against `getFunctions(app, 'us-east1')`
- auth helpers and the App Check and Crashlytics setup

Initialisation:
- Firestore: `persistence: true`, `cacheSizeBytes: 50 MB`.
- App Check:
  - **production:** Play Integrity on Android, App Attest with DeviceCheck fallback on iOS;
  - **development:** the debug provider;
  - **emulator:** skipped.
- Emulator target: connects auth, firestore and functions to `10.0.2.2` / `127.0.0.1` on ports 9765, 8765 and 5765.

**Fallback.** If the scaffold cannot produce a working RNFB release build, the wrapper switches to Firebase JS SDK 13.4.0:
- `initializeAuth` with React Native persistence on kv-store;
- memory cache plus a kv snapshot of the jobs feed;
- no App Check and no Crashlytics.

No feature code changes in that case.

### 6.2 Session and roles

`useSession()` returns `loading | signedOut | signedIn`. The signed-in state carries:
- `uid, email, emailVerified, role, supported, claimsRole`
- `profile` (`users/{uid}`, live) and `profileStatus`
- `entitlements` (`entitlements/{uid}`, live)
- `suspended`, `isStaff`

Role resolution matches the web:
- claims `staff` / `staff_inactive` win;
- otherwise any other claims role is used (legacy `admin`, `employee` and `support` are ignored);
- otherwise `profile.role`.

After sign-up, the app polls `getIdTokenResult(true)` every 1 s for up to 10 s, but it never blocks on this. Callables and rules fall back to `users/{uid}.role`.

Sign-out:
1. Runs registered hooks (unregister the push device, cancel reminders) with a 3-second budget.
2. Calls Firebase `signOut`.
3. Clears per-user kv entries.
4. Sets `leta:wipeFirestoreCache`, so the next launch runs `clearPersistence()` before first use. This keeps a shared device private.

### 6.3 Reads

| Use | Query | Index | Mode |
|---|---|---|---|
| Feed | `jobs` where `status=='open'`, `visibility=='public'`, orderBy `postedAt desc`, limit 300, then core `isListable` | exists | One-off get. Cache first; server if older than 15 min, plus pull-to-refresh (at most once per 30 s). |
| Job detail | `jobs/{id}` (readable when open+public or owned) | – | get |
| Has applied? | `applications` where `techId==uid`, `jobId==X`, limit 1 | merged single-field | get |
| Technician applications | `applications` where `techId==uid`, orderBy `createdAt desc`, limit 100 | exists | listener |
| Client jobs | `jobs` where `clientId==uid`, orderBy `postedAt desc`, limit 200 | exists | listener |
| Client applicants | `applications` where `clientId==uid`, orderBy `createdAt desc`, limit 200 | exists | listener |
| User stores | `users/{uid}/{savedJobs,tracker,launchpad,alerts}` | – | listeners (shared provider) |
| Inbox | `users/{uid}/notifications` where `createdAt > Timestamp(0)` desc limit 30, **plus** where `createdAt > ''` desc limit 30, merged and sorted on the device | single-field | listener (works around the string/Timestamp bug until the backend fix) |
| Unread badge | `notifications` where `read==false`, limit 99 | single-field | listener |
| Support | `support_tickets` where `requesterId==uid`, orderBy `createdAt desc`, limit 50; ticket and `messages` asc limit 200 | exists | listener (only while open) |
| Remote config | `config/mobile` (public read) | – | get at launch, cached 6 h |

### 6.4 Writes

All writes go through callables or the allow-listed fields in `firestore.rules`.

**Callables:**
- `applyToJob`
- `updateApplication`
- `clientSaveJobs`
- `clientJobAction`
- `deleteMyAccount` (new)
- `registerDevice` / `unregisterDevice` (new)

**Direct writes:**
- User subcollections:
  - `savedJobs`: `{jobId, title, sourceName, savedAt}`
  - `tracker`: `{jobId?, title, sourceId, sourceName, url?, status, notes, followUpAt?, calc?, createdAt, updatedAt}`
  - `launchpad`: `{sourceId, stepsDone[], status, notes, updatedAt}`
  - `alerts`: `{name ≤120, query map, active, channel}`
- Profile fields, never the protected ones:
  - `displayName, phone, state, city, zip, radiusMiles, skills, certifications, bio, companyName, notificationPrefs, updatedAt`
  - `termsAcceptedAt` and `termsVersion` at create only
- `notifications`: only `read` and `readAt`, or delete.
- `support_tickets`: create with exactly the allowed keys; `messages` from the requester; status `open` / `resolved`.

**App-side quotas** (the server doesn't enforce these):
- tracker: 10 items, unlimited with Pro;
- saved searches: 1, or 25 with Pro or Bid Desk.

Both are computed with core `limitFor`. Guest-data migration respects them; items over the limit stay on the device.

### 6.5 Offline behaviour

- **Fully offline:** feed (cached), Launchpad (bundled), calculator, tracker, saved jobs, alerts, inbox (cached). Firestore queues writes.
- **Needs the network:** callables. Their buttons are disabled while offline and say why.
- **Banners:** "You're offline". "Showing results saved {time}" when the feed comes from cache.

### 6.6 Running cost

- **Firestore reads:** about 300 per cold feed load (cache-first, 15-minute throttle).
  - At 1,000 daily users and 4 opens a day, that's ≈1.2M reads/day, about $20–25/month.
  - The free tier (50k/day) covers about 40 daily users.
  - At 200+ daily users, move to the aggregator-published feed snapshot (v1.1).
- **FCM and Crashlytics:** free.
- **Play Integrity:** free within the default quota (token TTL 12 h).
- **Builds:** GitHub Actions minutes only.

### 6.7 packages/core

**Metro config:**
- `watchFolders: [../packages/core]`
- `extraNodeModules['@leta/core'] = ../packages/core`
- `nodeModulesPaths: [mobile/node_modules]`
- `inlineRequires: true`, so the 175 KB registry is evaluated lazily

**Tooling:** TypeScript uses `paths` with `allowJs`. Jest uses `moduleNameMapper`, plus `modulePaths: [mobile/node_modules]` so the Babel-compiled core finds its helpers.

**Hermes compatibility:** core relies on BigInt, `matchAll`, `normalize`, regex lookbehind, the sticky flag, `URL` and `URLSearchParams`. All run on Hermes V1 with Expo's WHATWG URL implementation.

**Guards:**
- Mobile CI runs `expo export` (Hermes compile) on every core change.
- Core must stay free of Node-only APIs.
- Launchpad steps are stored as **indexes**, so the core convention is append-only steps per source (never reorder or remove steps). Changing a step's meaning needs a new source version.

---

## 7. Notifications and push

### Pipeline

1. A callable or the aggregator writes `users/{uid}/notifications/{id}` with `{type, title, body, category, route, url, jobId?, applicationId?, supportTicketId?, read:false, createdAt: Timestamp}`.
2. `onNotificationCreated` (Cloud Functions) does the following:
   - claims idempotency;
   - checks `users/{uid}.notificationPrefs[category]`;
   - reads `users/{uid}/devices`;
   - sends `admin.messaging().sendEach` using FCM HTTP v1;
   - prunes dead tokens.

### Message format

- `notification {title, body}`
- `data {notificationId, type, category, route, url}`, all strings
- `android.notification.channelId = category`
- `collapseKey` for `job_alert`

### Credentials

- **Android:** `google-services.json` in the build, and the Firebase Cloud Messaging API (V1) enabled on `leta-e7d8d`.
- **Server:** the default Functions service account. No secrets.
- **iOS (later):** an APNs .p8 key uploaded to Firebase.

### Android channels

Created on the device when permission is granted:
- `applications`, `my_jobs`, `job_alerts`, `account`, `support`: server-sent categories;
- `reminders`: local reminders;
- `general`: default.

The v1.1 channels (`offers`, `tickets`, `messages`, `live`) are added when on-demand ships.

### Permission

`POST_NOTIFICATIONS` is requested **in context only**, after an in-app explanation sheet, at these moments:
- saving a search;
- after applying;
- after a client submits a job;
- the inbox "Turn on" card;
- Settings → Notifications.

It is never requested at first launch, and declining never blocks anything.

### Token lifecycle

- The `deviceId` is a random value held in SecureStore.
- `registerDevice` is called after sign-in, when the token changes, and at most once a day on foreground.
- Sign-out calls `unregisterDevice`, then `unregisterForNotificationsAsync()`, so the FCM token is deleted.
- The server removes duplicate tokens across accounts.

### Taps

The app reads `data.route`, falling back to a type→route mapping, then validates it with `isAllowedAppPath`. If the notification belongs to a different uid, the app opens the inbox instead.

| Notification type | Route |
|---|---|
| `application.new` / `withdrawn` | `/applicants/<applicationId>` |
| `application.shortlisted` / `hired` / `declined` | `/work/applications/<applicationId>` |
| `job.approved` / `rejected` | `/client/<jobId>` |
| `verified.requested` | `/account/plan` |
| `job_alert`, one job | `/jobs/<id>` |
| `job_alert`, several jobs | `/jobs?alert=<alertId>` |
| `support.reply` | `/account/support/<ticketId>` |

### Local reminders

A tracker item with `followUpAt` set and an active status gets a notification at 09:00 local time on that day:
- channel `reminders`, identifier `followup:<id>`;
- inexact timing, so no exact-alarm permission is needed;
- at most 30 scheduled at once.

---

## 8. Monetization and payments

| | Policy |
|---|---|
| **Android v1** | Consumption-only. Plans bought on the web unlock features through `entitlements/{uid}` (Play: "any app may be consumption-only… no parity required"). The app has no prices, no "Upgrade", no links to pricing or checkout, and never opens the Stripe billing portal. At a limit it shows neutral text. Legal and help links go to stripped, nav-free pages under `https://leta.repair/app-legal/…`, so they never lead to Pricing. |
| **iOS v1** | Same build, **US storefront only**. Apple 3.1.3(b) and 3.1.3(g) (boosts) are a risk outside the US. Add StoreKit in-app purchase before expanding to other storefronts. |
| **v1.1 on-demand** | Stripe PaymentSheet for **physical** IT service. Play billing must not be used for these, and Apple 3.1.3(e) agrees. It ships only after the backend computes the amount on the server and the webhook verifies the amount. |

---

## 9. Security

**Android manifest**
- `allowBackup=false`, and no data-extraction backups.
- Production allows no cleartext traffic. Its network security config is `cleartextTrafficPermitted=false` with no exceptions. The development and e2e variants allow cleartext to `10.0.2.2`, `localhost` and `127.0.0.1` only.
- R8 minify and resource shrinking in release builds. The `mapping.txt` goes to Crashlytics and Play.
- `blockedPermissions`:
  - storage and media: `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, `READ_MEDIA_*`;
  - location, camera and microphone;
  - alarms and screen: `SCHEDULE_EXACT_ALARM`, `USE_EXACT_ALARM`, `USE_FULL_SCREEN_INTENT`, `FOREGROUND_SERVICE*`, `SYSTEM_ALERT_WINDOW`;
  - other: `READ_CONTACTS`, `READ_PHONE_STATE`, `com.google.android.gms.permission.AD_ID`.
- CI compares the merged-manifest permissions against a reviewed allow-list and fails on any addition.

**No secrets in the bundle**
- Firebase config is native (`google-services.json`).
- `EXPO_PUBLIC_*` holds only non-secret switches.
- CI scans the Hermes bundle for key patterns, emulator hosts and placeholder screens.

**Storage**
- SecureStore holds the device id.
- Firebase Auth tokens are managed natively.
- kv-store holds only non-sensitive data. Pasted ticket text is never persisted.

**Links**
- Incoming deep links and notification routes are allow-listed (§5).
- `next` parameters are internal paths only.
- External URLs must pass core `safeUrl`, be https, and open in Custom Tabs. There is no WebView.

**Server-side**
- Firestore rules and callables are the authority; the app mirrors their limits for UX.
- App Check ships in monitor mode. Enforcement waits until the website adopts App Check (reCAPTCHA Enterprise), because both share one backend. `registerDevice` is enforced first.

**Rooted and jailbroken devices**
- They are not blocked or detected on the device. Detection is bypassable and hurts legitimate users.
- Integrity is checked on the server with Play Integrity App Check.

**Privacy**
- Crashlytics gets the uid only: no email and no free text.
- Sign-out wipes the Firestore cache on the next launch.
- Account deletion is in the app and on the web.

**User-generated content**
- "Report this job" and "Report applicant" create a `compliance` support ticket.
- v1 has no 1:1 messaging, so there is no block feature.

---

## 10. Remote config and feature flags

`config/mobile` is public-read and written by an Admin script:

```
{ android: { minBuild, latestBuild, storeUrl }, ios: { minBuild, latestBuild, storeUrl },
  maintenance: { active, message }, features: { <flag>: boolean }, supportUrl, deleteAccountUrl, updatedAt }
```

Effective flag = `built && (config.features[flag] ?? defaultOn)`. Remote config can switch off any feature that is built, or switch on one that is built but off by default. It can never enable code that isn't in the binary.

| Flag | Built | Default | Turned on when |
|---|---|---|---|
| applyInLeta, guidedApply, savedSearches, clientPosting, clientPasteImport, supportTickets, followUpReminders, crashReporting | yes | on | — (kill switches) |
| pushNotifications | yes | off | backend push is deployed |
| alertDeliveryAllPlans | yes | off | the aggregator delivers alerts on every plan |
| contactAfterHire | yes | off | `updateApplication` writes `contact` |
| onDemand, googleSignIn, ticketOcr, shareTarget, csvImport, docUpload | no | off | v1.1+ |

- **Forced update:** if `android.minBuild` > the native `versionCode`, the app shows `/update-required` with a Play Store button.
- **Soft update:** if `latestBuild` > the current build, a dismissible banner.
- **Maintenance:** `maintenance.active` shows a banner but keeps offline features usable.

---

## 11. Design system

- **Tokens** come from `website/assets/css/leta.css`:
  - light: `bg #f5f7fb`, `surface #fff`, `text #0f172a`, `accent #2563eb`, …
  - dark: `bg #0b1020`, `surface #121a2e`, `accent #60a5fa`, …
  - status colors (success, warning, danger, info) with surface and border variants;
  - spacing on a 4 pt grid; radii 6, 10, 14, 20, 28 and pill.
- **Theme preference:** System by default, or Light or Dark (Settings → Appearance).
- **Type:** Plus Jakarta Sans (OFL) embedded at build time in 5 static weights. Mobile scale: display 30, h1 24, h2 20, h3 17, body 16/24, small 14/20, caption 12, label 13. Money and counts use tabular numbers.
- **Icons:** Feather via `@expo/vector-icons`, mapped to the website's icon names.
- **Kit:** `@/ui` (Screen, Text, Button, Card, Badge, Chip, fields, Sheet, Toast, confirm, EmptyState, ErrorState, Skeleton, Callout, ProgressBar, Stepper, StatTile, DateField, TagInput, OfflineBanner).
- **Brand assets:**
  - opaque 1024 icon: white mark on #2563EB;
  - adaptive foreground inside the 66/108 safe circle, plus a monochrome layer;
  - splash: white mark on #2563EB (dark: #0B1020);
  - white notification silhouette;
  - Play 512 icon and 1024×500 feature graphic.

---

## 12. Accessibility (release criteria)

- TalkBack labels, roles and states on every control.
- Touch targets of 48 dp or more.
- Text and token pairs meet WCAG AA (tested in CI).
- Status is never shown by color alone.
- Layouts survive 200% font scale with no clipped text.
- Reduce motion is respected.
- Results are announced: toasts call `announceForAccessibility`.
- Focus order follows reading order.
- Forms show inline errors with `role="alert"`.
- Play pre-launch accessibility report has zero critical issues.
- A manual TalkBack pass is on the release checklist.

---

## 13. Performance budgets

| Metric | Budget |
|---|---|
| Cold start to interactive (cached feed), mid-range Android | < 2.5 s |
| Play download size | < 25 MB per ABI (spike: 16 MB) |
| Hermes bundle | < 8 MB |
| Scrolling | 60 fps on the 300-job feed: FlashList, memoized cards, 30 per page |
| Memory | < 300 MB resident. Play's Feb 2027 limits are far higher. |
| Crash-free users | ≥ 99.5% |
| ANR rate | < 0.47% |

The splash screen is held only until fonts are loaded and the session is resolved, with a maximum of 2.5 s.

---

## 14. Quality

**Unit and component tests**
- Every feature has jest-expo tests.
- Shared code includes tests for: deep-link mapping, role resolution, quota, guest migration, the converter for the mixed timestamp types, and the friendly error table.

**CI: `.github/workflows/mobile.yml`**

Triggers on changes to `mobile/**`, `packages/core/**` or the workflow itself.

`checks` job:
- `typecheck`, `lint`, `test`
- `expo install --check`
- `expo export` (Hermes)
- bundle secret scan
- placeholder-route scan

`android-release` job (on main, tags `mobile-v*`, or manual):
- signed AAB and APK
- artifact checks: targetSdk, minSdk, versionCode, permissions allow-list, `allowBackup`, no cleartext, not debuggable, 16 KB alignment
- uploads the artifacts

Optional jobs:
- `publish-internal` (draft upload to the internal track)
- `e2e` (Maestro on an API 36 emulator against the Firebase emulators)

**Crash reporting:** Crashlytics (opt-out). Releases are watched in Play vitals and Crashlytics.

---

## 15. Backend dependencies

| Need | Owner | Blocks |
|---|---|---|
| `deleteMyAccount`, the `account_deletions` tombstone, `website/delete-account.html` | backend unit | **Play submission** |
| Nav-free `website/app-legal/{privacy,terms,help}.html`; final privacy policy that covers mobile data | backend unit + founder (legal) | **Play submission** |
| `config/mobile` rule and seed | backend unit | forced update and flags (the app works without them) |
| `registerDevice` / `unregisterDevice`, `devices` rules, `onNotificationCreated`, notification `route` / `category` | backend unit | `pushNotifications` flag |
| Aggregator `createdAt` as Timestamp; alert gating on `activePlans`/`limitFor` | backend unit | correct inbox order (worked around in the app); `alertDeliveryAllPlans` |
| `contact` on hire in `updateApplication` | backend unit | `contactAfterHire` |
| Structured error codes (`active_limit`) | backend unit | nicer limit messages (the app falls back to the server text) |
| `assetlinks.json` with the Play signing SHA-256 | backend unit + founder | App Link verification (links still open in the browser without it) |
| v1.1: offer creation, offers index, server-side quote and payment, ticket push producers, tech summary on the ticket, TURN | backend (later) | on-demand |

---

## 16. Risks and mitigations

| Risk | Mitigation |
|---|---|
| RNFB 27.2 on RN 0.88 / AGP 9.2 is untested | The scaffold gate builds and runs a release APK first; the JS SDK fallback sits behind the same wrapper. |
| `expo prebuild` in SDK 58 wipes `android/` | Scripts use `--clean` only on fresh builds and `--no-clean` locally; release artifacts are copied out. |
| Notification taps from a killed app don't route | Acceptance test on a device; fallback is to open the inbox. |
| packages/core is edited by others | Mobile CI runs on every core change; core stays Node-API-free; Launchpad steps are append-only. |
| Personal Play account rule (12 testers, 14 days) | Open an organization account (D-U-N-S). |
| Account deletion or legal pages missing at submission | These are P0 in the backend unit; the release checklist gates on them. |
| Feed read cost grows | Cache-first fetch with a throttle; CDN snapshot in v1.1. |
| Apple steering and in-app purchase rules | iOS launches in the US storefront only; StoreKit before other storefronts. |
| Zero-Tap Sign-In (Play, April 2027) | v1.2 adds a small native module for the Restore Credentials API; this is independent of `allowBackup=false`. |
| API 37 target (expected around Aug 2027); location button rules | Upgrade the Expo SDK every summer; v1 uses no location. |

---

## 17. Roadmap

**v1.1**
- On-demand service, customer side: request, server quote, Stripe PaymentSheet, live status, messages, cancel and rate.
- On-demand service, technician side: offers inbox, accept, active job (statuses, photos, signature), earnings from `payout`.
- Supporting pieces: push producers, CSV/JSON import, ticket screenshot OCR, share target, verification document upload.
- Aggregator feed snapshot on a CDN.
- App Check enforcement once the web has App Check.
- Predictive back.

**v1.2**
- Remote expert video (with TURN) and partner dispatch.
- Restore Credentials.

**iOS**
- Same codebase.
- Needs: Apple organization account, APNs key, `GoogleService-Info.plist`, App Attest, privacy manifest.
- TestFlight, then US-only App Store.
