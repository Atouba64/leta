# Leta: Google Play listing and policy answers (v1)

This file gives the Play Console answers for the **v1 build**: technician and client features, consumption-only. Update it whenever v1.1 adds on-demand payments, camera, location or messaging.

---

## 1. Store listing

| Field | Value |
|---|---|
| App name (≤30) | **Leta: IT Field Tech Jobs** (24) |
| Short description (≤80) | **Find IT field tech work, track jobs and check a ticket's real pay before you go.** (80) |
| Category | Business |
| Tags | Job search; Business tools |
| Contact email | support@leta.repair |
| Website | https://leta.repair |
| Phone | optional, founder decides |
| Privacy policy | https://leta.repair/app-legal/privacy.html (nav-free; no Pricing link) |
| Default language | English (United States) |
| Countries | United States |
| Price | Free (no in-app products) |

### Full description (≤4,000; about 2,300 used)

```
Leta helps IT field technicians find work, decide what's worth taking and keep track of every job — and helps businesses hire them.

FIND IT FIELD WORK
• Browse open IT field jobs in one feed: work orders, contracts, staffing roles and public bids.
• Filter by skill (networking, POS, low voltage, cabling and more), state, job type, remote-friendly work and minimum hourly pay.
• Save jobs and searches and get notified when new jobs match.
• Apply to jobs posted on Leta in a few taps and follow each application's status.

LAUNCHPAD: GET SET UP ON FIELD PLATFORMS
• Step-by-step guides for signing up on field service marketplaces, staffing boards and government vendor portals.
• Track your progress on each platform and keep private notes.
• You sign up on each platform yourself. Leta never logs in to other platforms for you.

PASTE-A-TICKET PROFIT CHECK
• Paste a work order and see what it really pays after platform fees, driving, expenses and taxes.
• Get a clear take it, negotiate or pass verdict, plus a suggested counter-offer.
• The text you paste stays on your phone, and the calculator works offline.

TRACK YOUR WORK
• Log jobs you apply to anywhere, set follow-up reminders and record results.
• Your tracker, saved jobs and Launchpad progress sync with your Leta account on the web.

FOR BUSINESSES HIRING TECHNICIANS
• Post IT field jobs, or turn a pasted job description into a draft.
• Review applicants, shortlist and hire.
• Manage your posted jobs from your phone.

PRIVACY AND CONTROL
• No ads. We don't sell your data.
• Delete your account at any time in the app (Account > Delete account) or at leta.repair/delete-account.html.

ABOUT JOB SOURCES
Leta is not affiliated with, endorsed by or sponsored by any job board, marketplace or platform named in the app; those names are trademarks of their respective owners. Government opportunities come from public sources such as SAM.gov (https://sam.gov) and Virginia eVA (https://eva.virginia.gov). Leta is not a government agency and does not represent any government entity.

Leta is made by Leta Technologies LLC in Lynchburg, Virginia. Questions: support@leta.repair
```

### Metadata rules

These apply to every listing text, including release notes:
- no prices, "free", "best", "#1", "new" or "top";
- no emojis or ALL CAPS words in the title;
- no third-party names in the title, icon or developer name;
- no promise of features that aren't in the build (no on-demand service in v1);
- no mention of buying plans on the web.

### Release notes template (≤500)

```
• <What's new, user-facing>
• Fixes and performance improvements
```

---

## 2. Graphics

| Asset | Spec | Source |
|---|---|---|
| App icon | 512×512 32-bit PNG, full-bleed square, ≤1 MB | `mobile/store-assets/play-icon-512.png` |
| Feature graphic | 1024×500, 24-bit PNG, no alpha. #2563EB background with the white Leta lockup and "Find IT field work. Know what it pays." No prices, no third-party logos, no device frames. | `mobile/store-assets/feature-graphic-1024x500.png` |
| Phone screenshots | 8 × 1080×1920 PNG (9:16). Captions ≤20% of the image area, in Plus Jakarta Sans. | Maestro `e2e/flows/screenshots.yaml` → `mobile/e2e/screenshots/` |
| Tablet (recommended) | 4 × 1920×1200 (10") from the same flows on a tablet AVD | same |
| Video | none for v1 | — |

### Screenshot plan

All screenshots are taken from the release build against seeded demo data on the emulator:
- light theme, except shot 8;
- status bar cleaned with `adb shell settings put global sysui_demo_allowed 1`;
- demo job titles are generic, and sources shown are Leta or generic. No third-party logos.

| # | Screen | Caption |
|---|---|---|
| 1 | Jobs feed with filters chips | Find IT field work in one feed |
| 2 | Job detail (Leta job) | See pay, schedule and requirements up front |
| 3 | Calculator result with "Negotiate first" verdict and counter-offer | Know what a ticket really pays |
| 4 | Launchpad platform guide with steps | Get set up on field platforms, step by step |
| 5 | Tracker with follow-ups | Track every job and follow-up |
| 6 | Applications list with statuses | Follow your applications |
| 7 | Client: applicants for a job | Hiring? Review applicants and hire |
| 8 | Dark mode feed | Easy on the eyes, day or night |

---

## 3. App content answers

### Privacy policy
`https://leta.repair/app-legal/privacy.html`. Before submission, the policy must be final (no "Draft" banner) and must cover the data in §4: account data, profile, push tokens and device identifiers, crash logs, support messages, retention and deletion.

### Ads
**No.** The app contains no ads.

### App access
Choose "All or some functionality is restricted", then add the following instructions and accounts. The passwords are entered only in Play Console.

```
Most features need an account. Browsing the job feed, Launchpad guides and the Paste-a-Ticket calculator work without signing in.
These accounts have no 2-step verification, don't need email verification, never expire and contain sample data:
1. Technician — reviewer-tech@leta.repair: job feed and filters, save a search, apply to the job "DEMO – Network install, Lynchburg VA" (Jobs tab), Launchpad, calculator (paste any work order text), tracker, applications (My work tab).
2. Client — reviewer-client@leta.repair: My jobs tab (post a job, submit for review), Applicants tab (seeded applicant; shortlist/hire), report an applicant.
3. Account deletion — reviewer-delete@leta.repair: Account > Delete account (type DELETE, enter the password).
Notifications are optional; the app works if you decline them. Location and camera are not used.
```

### Content rating (IARC questionnaire)

| Question | Answer |
|---|---|
| Category | Reference, News, or Educational? No. Use **"All Other App Types"** (utility/productivity/communication). |
| Violence, fear, sexuality, nudity, language, controlled substances, crude humor | No |
| Gambling, simulated gambling, real-money contests | No |
| Users can interact or exchange content | **Yes**: job posts, application notes and support conversations |
| Shares the user's current physical location with other users | No |
| Users can purchase digital goods | No |
| Unrestricted web access or search engine | No |
| Expected result | Everyone / PEGI 3 with a "Users Interact" descriptor |

Re-submit the questionnaire when v1.1 adds messaging between customers and technicians.

### Target audience and content
- Age groups: **18 and over** only.
- Appeals to children: No.
- Turn on **Restrict Minor Access**.

### Other declarations

| Section | Answer |
|---|---|
| News app | No |
| COVID-19 contact tracing / status | No |
| Government apps | **No**. The app is not affiliated with any government. The description carries the disclaimer and .gov source links. |
| Financial features | "My app doesn't provide any financial features" |
| Health apps | No health features |
| Advertising ID | **No**. CI checks that `com.google.android.gms.permission.AD_ID` is absent from the merged manifest. |
| Data safety | §4 |
| Sensitive permissions (location, exact alarm, full-screen intent, foreground service, photos and media) | None declared. None are in the manifest. |
| Trader status | Trader: Leta Technologies LLC (address, phone and email shown to EEA/UK users) |

---

## 4. Data safety (v1 build)

### Top-level answers

| Question | Answer |
|---|---|
| Does your app collect or share any of the required user data types? | **Yes** |
| Is all of the user data collected by your app encrypted in transit? | **Yes** (TLS to Firebase, Cloud Functions and FCM) |
| Account creation methods | **Username and password** (email + password) |
| Delete account URL | **https://leta.repair/delete-account.html** |
| Can users request that some data be deleted without deleting the account? | **Yes**: tracker items, saved jobs, saved searches, Launchpad notes and notifications can be deleted in the app, and anything else through support |
| Independent security review | No |
| Data shared with third parties | **None.** Firebase/Google Cloud are service providers, and a technician's application being visible to the client is a user-initiated transfer. |

### Data types (collected = Yes, shared = No for every row)

| Category → type | Required / optional | Purposes | What it is |
|---|---|---|---|
| Personal info → Name | Required | App functionality, Account management | Display name; client company name |
| Personal info → Email address | Required | App functionality, Account management, Developer communications | Sign-in and account emails |
| Personal info → User IDs | Required | App functionality, Account management, Fraud prevention/security | Firebase user id |
| Personal info → Address | Optional | App functionality | Home state, city and ZIP; job locations a client posts |
| Personal info → Phone number | Optional | App functionality, Account management | Profile phone (shared with the other side only after a hire) |
| Personal info → Other info | Optional | App functionality, Personalization | Skills, certifications, travel radius, bio |
| Financial info → Other financial info | Optional | App functionality | Saved calculator results on tracker items (pay, net, effective hourly). Pasted ticket text is **not** collected. |
| Messages → Other in-app messages | Optional | App functionality, Customer support | Support tickets and replies; application notes to clients |
| App activity → In-app search history | Optional | App functionality, Personalization | Saved searches |
| App activity → Other user-generated content | Optional | App functionality | Job posts, applications, tracker entries and notes, Launchpad notes, reports |
| App activity → Other actions | Optional | App functionality | Saved jobs, Launchpad progress, notification read state |
| App info and performance → Crash logs | Optional (users can turn it off) | App functionality, Analytics | Crashlytics stack traces and device state |
| App info and performance → Diagnostics | Optional | App functionality, Analytics | Crashlytics device and OS metadata |
| Device or other IDs | Required | App functionality, Fraud prevention/security | FCM registration token, Firebase installation ID, Crashlytics installation UUID, app-generated device id, Play Integrity tokens (App Check) |

### Not collected in v1

| Category | Not collected |
|---|---|
| Location | Approximate and precise |
| Financial | Payment info, purchase history, credit info |
| Health and fitness | everything |
| Photos, videos and audio | everything |
| Files and docs | everything |
| Calendar and contacts | everything |
| Web browsing and installed apps | everything |
| App interactions (analytics) | everything |

### What changes in v1.1

| v1.1 addition | Data safety change |
|---|---|
| On-demand payments | Financial info → User payment info (Stripe) and Purchase history. Device IDs: Stripe collects ANDROID_ID for fraud prevention. |
| Ticket photos and signatures | Photos |
| Service address | Address (required for on-demand) |
| Technician en-route location | Precise location, plus a Play declaration if the app targets API 37 |
| Verification documents | Files and docs |
| Customer and technician messaging | Messages; also add report/block |

### Apple App Privacy (for iOS later)

- **Linked to the user:** Contact Info (Name, Email, Phone, Physical Address), User Content (Customer Support, Other User Content, Emails or Text Messages), Identifiers (User ID, Device ID), Search History, Diagnostics (Crash Data, Performance Data), Other Data (skills, certifications), Financial Info (Other).
- **Used for tracking:** none, so there is no App Tracking Transparency prompt.
- **Purposes:** App Functionality, plus Analytics for diagnostics only.

---

## 5. Reviewer demo data (create before submission)

Create the accounts on production through `scripts/mobile/seed-reviewer-accounts.mjs`, which the backend unit provides. Re-run the script after each review cycle to reset the data.

| Account | Role and seeded data |
|---|---|
| `reviewer-tech@leta.repair` | `field_tech`. Profile with state VA, ZIP 24501, skills networking/POS. 3 tracker items (1 with a follow-up), 1 saved search, Launchpad progress on 2 platforms, 1 notification. |
| `reviewer-client@leta.repair` | `customer`, company "Demo Facilities Co.". One open job, "DEMO – Network install, Lynchburg VA" (`applyMode: leta`), and one draft. One applicant from a seeded demo technician. |
| `reviewer-delete@leta.repair` | `field_tech` with minimal data. Recreate it after every review. |

Rules for the accounts:
- passwords are random, at least 16 characters, stored in the vault and entered only in Play Console;
- no 2-step verification;
- `emailVerified` set to true by the Admin SDK.
