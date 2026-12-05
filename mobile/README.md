# Leta mobile app

Expo SDK 58 / React Native 0.88 / React Native Firebase. Android first (Google Play), iOS from the same code later.

- Architecture, decisions and ownership: [`docs/mobile/ARCHITECTURE.md`](../docs/mobile/ARCHITECTURE.md)
- Build, sign and publish: [`docs/mobile/RELEASE.md`](../docs/mobile/RELEASE.md)
- Play listing and policy answers: [`docs/mobile/STORE-LISTING.md`](../docs/mobile/STORE-LISTING.md)

## Quick start

```bash
export PATH=/opt/homebrew/opt/node@24/bin:$PATH            # Node 24 (23 is unsupported)
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools ANDROID_SDK_ROOT=$ANDROID_HOME
export JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-24.jdk/Contents/Home

cd mobile
npm ci
npm run typecheck && npm run lint && npm test

npm run emulators                                   # Firebase auth + firestore emulators (project demo-leta)
APP_VARIANT=development EXPO_PUBLIC_FIREBASE_TARGET=emulator npm run android   # dev client, package repair.leta.app.dev
npm start                                           # Metro on port 8099
```

### Variants and Firebase targets

| `APP_VARIANT` | Package | Name | `EXPO_PUBLIC_FIREBASE_TARGET` | Firebase config |
|---|---|---|---|---|
| `development` (default) | `repair.leta.app.dev` | Leta Dev | `emulator` (default) | `firebase/*.demo.*` (demo-leta; emulators at 10.0.2.2 / 127.0.0.1) |
| `development` | `repair.leta.app.dev` | Leta Dev | `production` | real `google-services.json` (test accounts only) |
| `production` | `repair.leta.app` | Leta | `production` (required) | real `google-services.json` (build fails without it) |

Real configs are never committed. Copy them from `~/.leta-secrets/firebase/` into `mobile/` (gitignored; check with `git check-ignore -v mobile/google-services.json`) or point `GOOGLE_SERVICES_JSON` / `GOOGLE_SERVICE_INFO_PLIST` at them.

## Commands

| Command | What |
|---|---|
| `npm start` | Metro (dev client) on 8099 |
| `npm run android` / `npm run ios` | build + install the dev client (`expo run:*`) |
| `npm run typecheck` | generate Expo Router types, then `tsc --noEmit` |
| `npm run lint` | ESLint (flat config, Prettier), zero warnings |
| `npm test` / `npm run test:ci` | jest-expo unit and component tests |
| `npm run export:android` | Hermes bundle (`dist/`) — with `LETA_EXPORT_ONLY=1 APP_VARIANT=production EXPO_PUBLIC_FIREBASE_TARGET=production` in CI |
| `npm run check:bundle -- --production` | secret scan of `dist/` |
| `npm run check:placeholders` | fails while any route renders `PlaceholderScreen` |
| `npm run build:android:release` | production AAB + APK signed with the upload key → `dist-android/<versionCode>/` |
| `npm run check:android -- dist-android/<versionCode>` | artifact checks (package, SDKs, permissions, backup, cleartext, 16 KB) |
| `npm run version:print` / `npm run version:bump -- patch\|minor\|major\|build` | `version.json` helper |
| `npm run doctor` | `expo-doctor` |

Release APK of the development variant against the emulators (what the scaffold gate runs):

```bash
APP_VARIANT=development EXPO_PUBLIC_FIREBASE_TARGET=emulator npx expo prebuild -p android --no-install --clean
(cd android && APP_VARIANT=development EXPO_PUBLIC_FIREBASE_TARGET=emulator NODE_ENV=production ./gradlew assembleRelease)
```

iOS simulator (later): `APP_VARIANT=development EXPO_PUBLIC_FIREBASE_TARGET=emulator npx expo run:ios --configuration Release`.

## Typed routes

`experiments.typedRoutes` is **on**. `npm run typecheck` first runs `npm run typegen` (`expo customize tsconfig.json`),
the headless way in SDK 58 to write `.expo/types/router.d.ts` (and `expo-env.d.ts`) without starting Metro, so it
passes on a clean checkout. `expo-env.d.ts` is committed: the command re-adds it to `.gitignore`, and the
`!expo-env.d.ts` line after that block keeps it tracked. Route builders in `src/lib/routes.ts` return plain path
strings typed as `Href`; always navigate with them (`router.push(routes.job(id))`).

## Layout and ownership

```
src/app/          routes (scaffold owns _layout, index, +not-found, +native-intent, update-required, tab layouts;
                  units own their placeholder leaf files)
src/lib/          firebase wrapper, session/roles, config + flags, routes, deeplinks, errors, format, net, storage, links
src/data/         models, converters, live hooks, jobs feed, per-user stores, callables, profile writes, unread count
src/theme/        tokens + ThemeProvider (design-system unit refines)
src/ui/           minimal UI kit with frozen props (design-system unit polishes)
src/components/   scaffold-owned shared components (AccountNotices, PlaceholderScreen, tab helpers)
src/features/<x>/ feature code; other features import only from src/features/<x>/public.ts
src/test-utils/   renderWithProviders + factories
jest/setup.ts     native module mocks
plugins/          withLetaAndroid config plugin (network security, no backups, Crashlytics mapping)
```

Rules (enforced by ESLint): app code never imports `@react-native-firebase/*` (use `@/lib/firebase`), and never
imports another feature's internals (only `@/features/<x>/public`).
