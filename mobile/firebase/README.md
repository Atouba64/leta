# Demo Firebase configs (emulator only)

`google-services.demo.json` and `GoogleService-Info.demo.plist` describe the fake project `demo-leta`
(api key `demo-api-key`, app ids `1:000000000000:…`). They are committed on purpose: they only work against
the local Firebase emulator suite, and every build with `EXPO_PUBLIC_FIREBASE_TARGET=emulator` uses them.

Real configs for project `leta-e7d8d` are never committed. Put them at `mobile/google-services.json` and
`mobile/GoogleService-Info.plist` (gitignored) or point `GOOGLE_SERVICES_JSON` / `GOOGLE_SERVICE_INFO_PLIST`
at them. See `docs/mobile/RELEASE.md`.
