# Leta native app: release and delivery

How to set up a machine, develop, test, version, sign, build and publish the Android app on Google Play. The iOS path comes later.

All commands run from `mobile/` unless a step says otherwise.

---

## 1. Toolchain

| Tool | Version / location |
|---|---|
| Node | **24.3+**. `export PATH=/opt/homebrew/opt/node@24/bin:$PATH`. Node 23 is not supported. Gradle and Xcode also call `node`, so Node 24 must come first on PATH. |
| JDK | Temurin 24 locally, at `/Library/Java/JavaVirtualMachines/temurin-24.jdk/Contents/Home`. Temurin 21 in CI. |
| Android SDK | `export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools ANDROID_SDK_ROOT=$ANDROID_HOME`. **Do not use `~/Library/Android/sdk`**: it is corrupted, with Finder-duplicated folders. |
| SDK packages | `platforms;android-37.0`, `build-tools;37.0.0`, `ndk;27.1.12297006`, emulator images `system-images;android-36;google_apis;arm64-v8a` and the `google_apis_ps16k` image (16 KB pages) |
| AVDs | `leta_spike_api36` and `leta_spike_api36_16k` already exist on the founder's Mac |
| Other tools | `bundletool` (brew), Maestro (for e2e), `firebase-tools` through `npm exec --prefix ../functions -- firebase` |

Disk space is tight (86% full). An Android release build uses about 5 GB, and an iOS build about 10 GB. Delete `android/app/build` and `dist-android/` when you're done.

**Ports.** Never use 5173, 5196, 5197, 5199, 8080, 9099, 9199, 4000, 4400 or any 82x1/92x1/93x1 port. The app uses:

| Service | Port |
|---|---|
| Metro | 8099 (`npm start`, `npm run android` and `npm run ios` pass `--port 8099`) |
| Auth emulator | 9765 |
| Firestore emulator | 8765 |
| Firestore websocket | 9155 |
| Functions emulator | 5765 |
| Emulator hub | 4410 |
| Emulator logging | 4510 |
| Eventarc | 9665 |
| Emulator UI | off |

---

## 2. Firebase project setup

These steps are done once, by the founder, in the Firebase console for `leta-e7d8d`.

**Status (2026-12-05).** Done:
- Apps registered:
  - Android `repair.leta.app` = `1:977631910626:android:bfab40455e9ae285449cbb`
  - Android `repair.leta.app.dev` = `1:977631910626:android:8704f158709d65a7449cbb`
  - iOS `repair.leta.app` = `1:977631910626:ios:6a3ef95c2e3cf10b449cbb`
- Real configs live outside the repo:
  - `~/.leta-secrets/firebase/google-services.json` (all Android clients);
  - `~/.leta-secrets/firebase/GoogleService-Info.plist`.
- GitHub repo secrets `GOOGLE_SERVICES_JSON_BASE64` and `GOOGLE_SERVICE_INFO_PLIST_BASE64` exist.
- Auth (email/password) is enabled.
- The Storage bucket `leta-e7d8d.firebasestorage.app` exists.
- Firestore rules and indexes are deployed.
- The SHA-1 and SHA-256 of the **upload key** are registered on the Android app.

Still open:
- step 2 (confirm the FCM V1 API);
- step 3 (App Check, which needs the Play app);
- step 4 (the app-signing key fingerprints, after the first Play upload);
- step 5 (confirm Crashlytics is enabled).

1. **Add the Android apps.** *(done)* Add `repair.leta.app` (production) and `repair.leta.app.dev` (development and e2e). Download `google-services.json`; it contains both apps.
   - Never commit it: gitleaks blocks Google API keys outside `website/`.
   - Keep it in the password manager and at `~/.leta-secrets/firebase/google-services.json`. For a local production build, copy it to `mobile/google-services.json` (gitignored at the root and in `mobile/.gitignore`; confirm with `git check-ignore -v mobile/google-services.json` before copying), or point `GOOGLE_SERVICES_JSON` at it.
   - CI reads it from the GitHub secret `GOOGLE_SERVICES_JSON_BASE64` *(done)*.
2. **Messaging.** Cloud Messaging must show **Firebase Cloud Messaging API (V1): Enabled**. The legacy API is not needed.
3. **App Check.** Register the Android app with the **Play Integrity** provider. This needs the Play app to exist and Play Integrity linked in Play Console under App integrity.
   - Token TTL: 12 h.
   - Add debug tokens for development devices: the app logs a debug token in dev builds; paste it into the console.
   - Keep enforcement **off** (monitor mode).
4. **SHA fingerprints.** The upload key's SHA-1 and SHA-256 are registered *(done)*. After the first Play upload, add the SHA-1 and SHA-256 of the **app signing key** (all keys shown under Play App Signing) and of the **upload key** to the Android app's settings.
5. **Crashlytics.** Enable it. No other products are needed, and Analytics stays off.

**Without the real config.** If no real `google-services.json` exists, builds fall back to `firebase/google-services.demo.json` (project `demo-leta`, emulator only). Production builds refuse to use the demo file.

**Which config a build uses:**
- `EXPO_PUBLIC_FIREBASE_TARGET=production` with a real file present → the real file.
- Any emulator-target build → the demo config (`demo-leta`), even when a real file is present, so the app's project id matches the emulator data.

---

## 3. Daily development

```bash
cd mobile
npm ci
# one-time per native change: build and install the dev client (variant development, package repair.leta.app.dev)
APP_VARIANT=development EXPO_PUBLIC_FIREBASE_TARGET=emulator npx expo run:android   # or =production to use real data with a test account
npm start                      # Metro on 8099 (dev client); press 'a' for Android
npm run emulators              # Firebase emulators (scaffold: auth + firestore; the quality unit adds functions and e2e seeding)
npm run typecheck && npm run lint && npm test
```

- **Prebuild.** `expo prebuild` in SDK 58 wipes and recreates `android/`. Locally, use `npx expo prebuild -p android --no-clean` unless you changed native config. Release scripts use `--clean` on purpose.
- **Firebase targets.** `EXPO_PUBLIC_FIREBASE_TARGET=emulator` connects to `10.0.2.2` on the Android emulator. Only development builds allow cleartext, and only to `10.0.2.2`, `localhost` and `127.0.0.1`.
- **packages/core.** It is compiled live through Metro, so changes in `packages/core` show up after a Metro reload. Run `npm test` in `mobile/` and `npm run test:core` at the root.
- **Branches.** `feature/mobile-*` → PR to `main`. CI must be green before you merge, and `main` is always releasable.

---

## 4. CI (`.github/workflows/mobile.yml`)

The workflow runs when any of these change: `mobile/**`, `packages/core/**`, `.github/workflows/mobile.yml`.

| Job | When | What it does |
|---|---|---|
| `checks` | every push and PR | 1. `npm ci`<br>2. `typecheck`, `lint`, `jest --ci`<br>3. `expo install --check`<br>4. `expo export --platform android` (Hermes)<br>5. bundle scan (no keys, no emulator hosts, no placeholder screens)<br>6. core tests |
| `android-release` | `main`, tags `mobile-v*`, manual | 1. `expo prebuild --clean` (production)<br>2. `gradlew bundleRelease assembleRelease`<br>3. artifact checks: targetSdk 36, minSdk 26, versionCode, permission allow-list, `allowBackup=false`, no cleartext, not debuggable, 16 KB alignment<br>4. uploads the AAB, the APK and `mapping.txt` (14 days)<br>If the signing secrets are missing, it builds with the debug key and uploads nothing. |
| `publish-internal` | tag `mobile-v*`, needs `PLAY_SERVICE_ACCOUNT_JSON`; environment `play-release` with you as required reviewer | Uploads the AAB and mapping to the **internal** track as a **draft** |
| `e2e` | manual | Runs Maestro flows on an API 36 emulator against the Firebase emulators. Uploads screenshots and logs. |

**Secrets** (all except the optional Play service account exist as of 2026-12-05):
- Repository secrets:
  - `GOOGLE_SERVICES_JSON_BASE64`
  - `GOOGLE_SERVICE_INFO_PLIST_BASE64`
- Environment **`play-release`**, which requires a reviewer and is limited to branch `main` and tags `mobile-v*`:
  - `ANDROID_UPLOAD_KEYSTORE_BASE64`
  - `ANDROID_UPLOAD_KEYSTORE_PASSWORD`
  - `ANDROID_UPLOAD_KEY_ALIAS`
  - `ANDROID_UPLOAD_KEY_PASSWORD`
- optional: `PLAY_SERVICE_ACCOUNT_JSON`. Add it to `play-release` when publishing is automated.

Jobs that sign must declare `environment: play-release`.

All third-party actions are pinned to full commit SHAs, as in `ci.yml`.

---

## 5. Versioning

`mobile/version.json`:

```json
{ "version": "1.0.0", "build": 1 }
```

- `versionName` is the `version` field.
- `versionCode` = `major*1000000 + minor*10000 + patch*100 + build`. For example, 1.0.0 build 1 → **1000001**, and 1.2.3 build 4 → 1020304. iOS `CFBundleVersion` uses the same integer.
- `npm run version:bump -- patch|minor|major` sets the new version and resets `build` to 1.
- `npm run version:bump -- build` is for re-uploading the same version: Play needs a new versionCode for every upload. A patch can have at most 99 builds.
- Release flow:
  1. Bump the version in a PR.
  2. Merge it.
  3. Tag `mobile-v<version>-b<build>`, for example `mobile-v1.0.0-b1`. CI builds the tag.
- `config/mobile.android.minBuild` and `latestBuild` use these integers.

---

## 6. Signing

### 6.1 Upload key (founder, once): **done**

The upload key exists. Its signing properties are in `~/.leta-secrets/android/upload.properties` (`chmod 600`; keys `storeFile`, `storePassword`, `keyAlias`, `keyPassword`), and the keystore stays outside the repo.

Its SHA-1 and SHA-256 are registered in Firebase, and CI has the matching secrets in the `play-release` environment.

`scripts/build-android-release.sh` reads that file by default. Override the path with `LETA_SIGNING_PROPERTIES`. Never copy the keystore into the repo, and never echo the passwords.

For reference, the key was created like this:

```bash
mkdir -p ~/secure/leta && chmod 700 ~/secure/leta
keytool -genkeypair -v -storetype PKCS12 -keystore ~/secure/leta/leta-upload.jks \
  -alias leta-upload -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=Leta Technologies LLC, O=Leta Technologies LLC, L=Lynchburg, ST=VA, C=US"
keytool -list -v -keystore ~/secure/leta/leta-upload.jks -alias leta-upload | grep -E "SHA1|SHA256"   # fingerprints → Firebase
```

- Store the `.jks` file and both passwords in the password manager. Keep an offline encrypted backup (USB in a safe).
- Never put it in the repo, Dropbox or email.
- Add it to GitHub secrets:
  - `base64 -i ~/secure/leta/leta-upload.jks` → `ANDROID_UPLOAD_KEYSTORE_BASE64`
  - the passwords and alias → their own secrets
- Local builds read `~/.leta-secrets/android/upload.properties` (`chmod 600`; `LETA_SIGNING_PROPERTIES` overrides the path):

  ```
  storeFile=/Users/<you>/secure/leta/leta-upload.jks
  storePassword=…
  keyAlias=leta-upload
  keyPassword=…
  ```

  `scripts/build-android-release.sh` passes these to Gradle as `ORG_GRADLE_PROJECT_android.injected.signing.*` environment variables. They are never placed on the command line or printed.

### 6.2 Play App Signing

- New apps are enrolled automatically, and Google generates and holds the app signing key.
- You only ever upload with the upload key. If the upload key is lost or leaked, request an upload key reset in Play Console under Setup → App integrity.
- After the first upload, copy **every** app-signing certificate fingerprint (SHA-1 and SHA-256) to:
  1. the Firebase Android app (needed for App Check and future Google sign-in);
  2. `website/.well-known/assetlinks.json`, generated by `node scripts/mobile/write-assetlinks.mjs --sha256 <fp> [--sha256 <upload fp>]` and deployed by Netlify. This verifies the `https://leta.repair/jobs…` App Links.

---

## 7. Building a release locally

```bash
cd mobile
export PATH=/opt/homebrew/opt/node@24/bin:$PATH ANDROID_HOME=/opt/homebrew/share/android-commandlinetools ANDROID_SDK_ROOT=/opt/homebrew/share/android-commandlinetools
export JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-24.jdk/Contents/Home
GOOGLE_SERVICES_JSON=~/.leta-secrets/firebase/google-services.json npm run build:android:release
#   = APP_VARIANT=production EXPO_PUBLIC_FIREBASE_TARGET=production npx expo prebuild -p android --no-install --clean
#     && (cd android && ./gradlew bundleRelease assembleRelease) with injected signing
#   → dist-android/<versionCode>/{app-release.aab, app-release.apk, mapping.txt}
npm run check:android -- dist-android/<versionCode>   # same checks as CI
```

Manual spot checks:

```bash
$ANDROID_HOME/build-tools/37.0.0/aapt2 dump badging app-release.apk | grep -E "package:|sdkVersion|targetSdkVersion|uses-permission"
$ANDROID_HOME/build-tools/37.0.0/aapt2 dump xmltree --file AndroidManifest.xml app-release.apk | grep -E "allowBackup|debuggable|networkSecurityConfig|usesCleartextTraffic"
$ANDROID_HOME/build-tools/37.0.0/zipalign -c -P 16 -v 4 app-release.apk | tail -1     # "Verification successful"
bundletool dump config --bundle=app-release.aab | grep -i alignment                     # PAGE_ALIGNMENT_16K
adb install -r app-release.apk && adb shell am start -W -n repair.leta.app/.MainActivity
```

---

## 8. Pre-release checklist (every production release)

**Builds and checks**
- [ ] `checks` and `android-release` are green on the tagged commit. The AAB comes from CI, or from a local build with identical checks.
- [ ] Maestro smoke flows pass against the emulators: guest calculator, guest Launchpad, guest feed, technician apply and withdraw, client post, delete account.

**Device testing**
- [ ] Manual pass on a 16 KB API 36 emulator and on one real phone (Android 10 or later):
  - sign up, sign in and sign out;
  - feed with no network (offline);
  - push received and tapped from a killed app;
  - reminder fires;
  - deep link `https://leta.repair/jobs.html#job=<id>` opens the job.
- [ ] TalkBack pass on the main flows, and 200% font scale.

**Policy and store**
- [ ] No prices, upgrade wording or links to pricing anywhere. `grep -ri "upgrade\|\$[0-9]" src/` gives no hits on user-facing strings.
- [ ] Data safety answers still match what the build does. Re-check if a new SDK or permission was added.
- [ ] `config/mobile` is updated: `latestBuild` is set. Raise `minBuild` only for breaking backend changes.
- [ ] Release notes are written. Language: en-US.

---

## 9. Google Play publishing runbook (organization account)

### Phase A: before creating the account

1. **D-U-N-S number** for **Leta Technologies LLC** (free, dnb.com). The legal name and address must match the Google payments profile **exactly**. It can take days or weeks, so start first.
2. **Admin account.** Create `play-admin@leta.repair` (Google account) with 2-step verification and an entry in the shared vault.
3. **Legal pages.** Counsel finalizes the privacy policy and Terms, including the mobile data types. Publish the nav-free pages (backend unit):
   - `https://leta.repair/app-legal/privacy.html`
   - `https://leta.repair/app-legal/terms.html`
   - `https://leta.repair/app-legal/help.html`
   - `https://leta.repair/delete-account.html`
4. **Account deletion.** `deleteMyAccount` is deployed, and the app's delete flow has been verified in production with a test account.

### Phase B: developer account

5. Sign up at play.google.com/console/signup. Pay the US$25 fee, choose **Organization** and fill in:
   - payments profile (must match D&B) and D-U-N-S;
   - organization phone and website `https://leta.repair`;
   - public developer name **Leta**;
   - developer email `support@leta.repair` and phone.
6. Verify the emails and phones with one-time codes. Complete identity verification.
7. **Trader declaration:** "I am a trader". This publishes the address, phone and email to EEA/UK users.
8. **Users and permissions.** Add a Google Cloud service account (Android Publisher API) with "Release to testing tracks" permission. Add its JSON key to the GitHub secret `PLAY_SERVICE_ACCOUNT_JSON` (optional).

### Phase C: create the app and do internal testing

9. **Create app** with these settings:
   - name **Leta: IT Field Tech Jobs**;
   - default language en-US;
   - App;
   - **Free** (this can't be changed later);
   - contact `support@leta.repair`.
   Accept the declarations. The package name is set by the first upload: `repair.leta.app`.
10. **First upload.** Testing → Internal testing → Create release → upload the CI AAB **by hand**. The API can't create the first release reliably.
    - Upload `mapping.txt`.
    - Add release notes.
    - Add the tester email list (up to 100) and roll out.
    - Share the opt-in link.
11. **Signing fingerprints.** Setup → App signing: copy the fingerprints to Firebase and send them to engineering for `assetlinks.json` (§6.2).
12. **Play Integrity.** Setup → App integrity → link the Play Integrity API to the GCP project `leta-e7d8d`.

### Phase D: App content (Policy → App content)

13. Fill in every form from **STORE-LISTING.md**:
    - privacy policy URL;
    - ads: No;
    - app access: reviewer accounts;
    - content rating (IARC);
    - target audience: 18+, with Restrict Minor Access on;
    - news: No; government: No; financial features: none; health: none;
    - Advertising ID: No;
    - **Data safety**;
    - no permission declarations.
    If Play asks for a permission declaration, a library added a permission. Fix the manifest; don't declare it.

### Phase E: store presence

14. **Store settings:**
    - category **Business**;
    - tags: Job search, Business tools;
    - contact email (website and phone optional);
    - external marketing opt-in: founder's choice.
15. **Main store listing:** text and graphics from STORE-LISTING.md. That means the 512 icon, the 1024×500 feature graphic, and at least 4 phone screenshots at 1080×1920 (8 planned). Tablet screenshots are recommended.
16. **Countries/regions:** United States only for v1. Decide whether to opt out of Play Catalog Access (third-party US stores).
17. Turn on **Managed publishing**.

### Phase F: closed test, then production

18. **Closed testing** track ("Field pilot"): 12–20 real technicians and clients, invited through a Google Group, for about 2 weeks.
    - Watch the pre-launch report (crashes, accessibility, security).
    - Fix and re-upload (bump the build).
    - Personal accounts would *require* 12 testers for 14 days; with an org account this is recommended, not required.
19. **Production.** Create the release by promoting the tested build. Set a **staged rollout of 20%** and send it for review. A first review can take up to about 7 days.
20. **After approval:**
    - Click Publish (managed publishing).
    - Raise `config/mobile.android.latestBuild`.
    - Watch Android vitals (crash rate ≤ 1.09%, ANR ≤ 0.47%) and Crashlytics for 48 h.
    - Increase the rollout to 50%, then 100%, over 3–5 days.

### Rollback and hotfix

- **Stop a bad rollout.** Production → Releases → **Halt rollout**. Users who already updated keep that build.
- **Ship a hotfix.**
  1. Branch from the release tag.
  2. Bump the patch.
  3. Tag, upload to internal, then promote to production with an expedited staged rollout.
- **Force users off a broken build.** Set `config/mobile.android.minBuild` to the hotfix versionCode:

  ```bash
  node scripts/mobile/set-mobile-config.mjs --android-min-build 1000101 --apply
  ```

  Use this sparingly: it blocks everyone on older builds.
- **Kill a broken feature** without a release: set `config/mobile.features.<flag>=false`.

### Ongoing obligations

- Re-check Data safety, IARC and target audience whenever features change.
- Keep 16 KB alignment; Play blocks unaligned updates from Feb 1, 2027.
- Feb 2027: memory limits and R8 (already on).
- April 2027: Zero-Tap Sign-In (Restore Credentials) is planned for v1.2.
- Yearly target-API bump: expect API 37 by about Aug 2027, which means an Expo SDK upgrade in the summer.
- Location-button rules apply from API 37 if location is ever added.

---

## 10. iOS path (after Android v1 is stable)

1. **Apple Developer Program** as an organization (D-U-N-S, US$99/yr). Create the App Store Connect app with bundle id `repair.leta.app`, named "Leta".
2. **Firebase:**
   - the iOS app is registered *(done)*: `1:977631910626:ios:6a3ef95c2e3cf10b449cbb`. Its plist is at `~/.leta-secrets/firebase/GoogleService-Info.plist` and in the secret `GOOGLE_SERVICE_INFO_PLIST_BASE64`. Local production builds copy it to `mobile/GoogleService-Info.plist` (gitignored) or set `GOOGLE_SERVICE_INFO_PLIST`;
   - upload an APNs Auth Key (.p8) to Cloud Messaging;
   - App Check with App Attest (and the DeviceCheck fallback).
3. **Push code:** `@react-native-firebase/messaging` on iOS only, with method swizzling disabled. `expo-notifications` gets the APNs token, then `setAPNSToken` and `getToken` give the FCM token, which is registered with `provider:'fcm'`.
4. **Build:**
   - `APP_VARIANT=production npx expo prebuild -p ios --clean`
   - `xcodebuild archive` from the workspace (Xcode 26+; the Mac has 27.2) with automatic signing
   - upload with `xcrun altool` / Transporter, or `fastlane pilot`
   - EAS Build/Submit is an optional paid shortcut.
   RNFB needs `useFrameworks: 'static'`; check that it works with the prebuilt RN core.
5. **Metadata:**
   - `supportsTablet: false`;
   - privacy manifest (tracking false);
   - export compliance: `usesNonExemptEncryption: false`;
   - App Privacy answers mirror Data safety;
   - review notes carry the reviewer accounts, with **no mention of web purchases**.
6. **Testing:** TestFlight internal, then external (Beta App Review), then App Store on the **US storefront only** (consumption-only, Apple 3.1.3). Add StoreKit in-app purchase before any other storefront.

---

## 11. Optional: EAS

Not needed. If remote builds are wanted later:
- `eas init` (creates an Expo account and project id);
- `eas.json` profiles that mirror the variants;
- `eas credentials` to upload the same upload keystore;
- `eas submit -p android --track internal`.

Because EAS uploads the whole git repo, `packages/core` resolves unchanged. Do not list `packages/` in `.easignore`.
