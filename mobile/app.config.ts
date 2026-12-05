import type { ConfigContext, ExpoConfig } from 'expo/config';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Leta native app config.
 *
 * Variants (APP_VARIANT):
 *   - development (default): package repair.leta.app.dev, "Leta Dev", Firebase emulator suite by default,
 *     cleartext allowed only to 10.0.2.2 / localhost / 127.0.0.1 (see plugins/withLetaAndroid.js).
 *   - production: package repair.leta.app, "Leta", production Firebase (leta-e7d8d), no cleartext,
 *     real google-services.json required (GOOGLE_SERVICES_JSON or ./google-services.json, both gitignored).
 *
 * EXPO_PUBLIC_FIREBASE_TARGET: 'emulator' | 'production'. Production builds must target production.
 * LETA_EXPORT_ONLY=1 lets `expo export` (JS only, CI) run without the real google-services.json.
 */
const v = JSON.parse(fs.readFileSync(path.join(__dirname, 'version.json'), 'utf8')) as {
  version: string;
  build: number;
};
const VARIANT = (process.env.APP_VARIANT ?? 'development') as 'development' | 'production';
if (VARIANT !== 'development' && VARIANT !== 'production') {
  throw new Error(`APP_VARIANT must be development or production (got ${String(VARIANT)})`);
}
const TARGET = (process.env.EXPO_PUBLIC_FIREBASE_TARGET ??
  (VARIANT === 'production' ? 'production' : 'emulator')) as 'production' | 'emulator';
if (TARGET !== 'production' && TARGET !== 'emulator') {
  throw new Error(`EXPO_PUBLIC_FIREBASE_TARGET must be emulator or production (got ${String(TARGET)})`);
}
if (VARIANT === 'production' && TARGET !== 'production') {
  throw new Error('production builds must use production Firebase');
}

const [maj, min, pat] = v.version.split('.').map(Number);
if (![maj, min, pat].every((n) => Number.isInteger(n) && n >= 0) || pat > 99 || min > 99) {
  throw new Error(`version.json: bad version ${v.version}`);
}
if (!Number.isInteger(v.build) || v.build < 1 || v.build > 99) {
  throw new Error(`version.json: build must be 1..99 (got ${v.build})`);
}
const versionCode = maj * 1_000_000 + min * 10_000 + pat * 100 + v.build;

// Real Firebase configs (gitignored; ~/.leta-secrets or CI secrets). Emulator-target builds always use the
// committed demo configs (project demo-leta) so they can never reach production and match the emulator data.
const realGs = process.env.GOOGLE_SERVICES_JSON ?? path.join(__dirname, 'google-services.json');
const hasRealGs = fs.existsSync(realGs);
if (VARIANT === 'production' && !hasRealGs && process.env.LETA_EXPORT_ONLY !== '1') {
  throw new Error('google-services.json missing for production build');
}
if (TARGET === 'production' && !hasRealGs && process.env.LETA_EXPORT_ONLY !== '1') {
  throw new Error('google-services.json missing: EXPO_PUBLIC_FIREBASE_TARGET=production needs the real config');
}
const realPlist = process.env.GOOGLE_SERVICE_INFO_PLIST ?? path.join(__dirname, 'GoogleService-Info.plist');
const hasRealPlist = fs.existsSync(realPlist);
const androidFirebaseConfig =
  TARGET === 'production' && hasRealGs ? realGs : './firebase/google-services.demo.json';
const iosFirebaseConfig =
  TARGET === 'production' && hasRealPlist ? realPlist : './firebase/GoogleService-Info.demo.plist';

const PKG = VARIANT === 'production' ? 'repair.leta.app' : 'repair.leta.app.dev';
const BRAND_BLUE = '#2563EB';

const BLOCKED = [
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_MEDIA_AUDIO',
  'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.USE_EXACT_ALARM',
  'android.permission.USE_FULL_SCREEN_INTENT',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.READ_CONTACTS',
  'android.permission.READ_PHONE_STATE',
  'com.google.android.gms.permission.AD_ID',
  // androidx.biometric (via expo-secure-store): the app never uses requireAuthentication.
  'android.permission.USE_BIOMETRIC',
  'android.permission.USE_FINGERPRINT',
  // Play Install Referrer (via expo-application): no attribution in v1.
  'com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE',
  // ShortcutBadger (via expo-notifications): legacy third-party launcher badges; the unread count lives in-app.
  'android.permission.READ_APP_BADGE',
  'com.anddoes.launcher.permission.UPDATE_COUNT',
  'com.htc.launcher.permission.READ_SETTINGS',
  'com.htc.launcher.permission.UPDATE_SHORTCUT',
  'com.huawei.android.launcher.permission.CHANGE_BADGE',
  'com.huawei.android.launcher.permission.READ_SETTINGS',
  'com.huawei.android.launcher.permission.WRITE_SETTINGS',
  'com.majeur.launcher.permission.UPDATE_BADGE',
  'com.oppo.launcher.permission.READ_SETTINGS',
  'com.oppo.launcher.permission.WRITE_SETTINGS',
  'com.sec.android.provider.badge.permission.READ',
  'com.sec.android.provider.badge.permission.WRITE',
  'com.sonyericsson.home.permission.BROADCAST_BADGE',
  'com.sonymobile.home.permission.PROVIDER_INSERT_BADGE',
  'me.everything.badger.permission.BADGE_COUNT_READ',
  'me.everything.badger.permission.BADGE_COUNT_WRITE',
];

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: VARIANT === 'production' ? 'Leta' : 'Leta Dev',
  slug: 'leta',
  owner: undefined,
  version: v.version,
  scheme: VARIANT === 'production' ? 'leta' : 'leta-dev',
  platforms: ['android', 'ios'],
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  icon: './assets/images/icon.png',
  android: {
    package: PKG,
    versionCode,
    googleServicesFile: androidFirebaseConfig,
    adaptiveIcon: {
      foregroundImage: './assets/images/adaptive-icon-foreground.png',
      monochromeImage: './assets/images/adaptive-icon-monochrome.png',
      backgroundColor: BRAND_BLUE,
    },
    allowBackup: false,
    blockedPermissions: BLOCKED,
    permissions: [],
    predictiveBackGestureEnabled: false,
    intentFilters:
      VARIANT === 'production'
        ? [
            {
              action: 'VIEW',
              autoVerify: true,
              category: ['BROWSABLE', 'DEFAULT'],
              data: [
                { scheme: 'https', host: 'leta.repair', pathPrefix: '/jobs' },
                { scheme: 'https', host: 'leta.repair', path: '/launchpad.html' },
                { scheme: 'https', host: 'leta.repair', path: '/calculator.html' },
              ],
            },
          ]
        : [],
  },
  ios: {
    bundleIdentifier: PKG,
    buildNumber: String(versionCode),
    supportsTablet: false,
    // SDK 56+: the built-in ios.deploymentTarget replaces expo-build-properties ios.deploymentTarget.
    deploymentTarget: '16.4',
    googleServicesFile: iosFirebaseConfig,
    config: { usesNonExemptEncryption: false },
    associatedDomains: VARIANT === 'production' ? ['applinks:leta.repair'] : [],
    privacyManifests: { NSPrivacyTracking: false, NSPrivacyTrackingDomains: [] },
  },
  plugins: [
    'expo-router',
    [
      'expo-build-properties',
      {
        android: {
          minSdkVersion: 26,
          // RNFB 27.2 pulls Firebase BoM 35.2 (firebase-auth 25), compiled with Kotlin 2.4 metadata; the RN 0.88
          // default (2.2) can't read it. Kotlin 2.3 reads n+1 metadata and uses Expo's decoupled KSP (2.3.7).
          kotlinVersion: '2.3.21',
          enableMinifyInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
        },
        ios: { useFrameworks: 'dynamic' },
      },
    ],
    '@react-native-firebase/app',
    '@react-native-firebase/auth',
    '@react-native-firebase/app-check',
    '@react-native-firebase/crashlytics',
    [
      'expo-notifications',
      { icon: './assets/images/notification-icon.png', color: BRAND_BLUE, defaultChannel: 'general' },
    ],
    [
      'expo-splash-screen',
      {
        image: './assets/images/splash-icon.png',
        imageWidth: 200,
        backgroundColor: BRAND_BLUE,
        dark: { image: './assets/images/splash-icon.png', backgroundColor: '#0B1020' },
      },
    ],
    [
      'expo-font',
      {
        fonts: [
          './assets/fonts/PlusJakartaSans-Regular.ttf',
          './assets/fonts/PlusJakartaSans-Medium.ttf',
          './assets/fonts/PlusJakartaSans-SemiBold.ttf',
          './assets/fonts/PlusJakartaSans-Bold.ttf',
          './assets/fonts/PlusJakartaSans-ExtraBold.ttf',
        ],
      },
    ],
    // configureAndroidBackup:false — withLetaAndroid installs exclude-everything backup rules instead.
    ['expo-secure-store', { configureAndroidBackup: false }],
    '@react-native-community/datetimepicker',
    [
      './plugins/withLetaAndroid',
      {
        variant: VARIANT,
        firebaseTarget: TARGET,
        crashlyticsMappingUpload: VARIANT === 'production' && hasRealGs,
      },
    ],
  ],
  experiments: { typedRoutes: true, reactCompiler: true },
  extra: { variant: VARIANT, firebaseTarget: TARGET, versionCode },
});
