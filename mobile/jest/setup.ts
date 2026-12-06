/**
 * Global Jest setup: mocks every native module the app touches so unit tests run in Node.
 *
 * Firebase mocks are inert jest.fn() stubs (no fake database). Override per test, e.g.
 *   import { getDocs } from '@react-native-firebase/firestore';
 *   jest.mocked(getDocs).mockResolvedValueOnce(...)
 * Prefer injecting state through the providers' `value` props (see src/test-utils).
 */
/* eslint-disable @typescript-eslint/no-require-imports */

/* ------------------------------------------------------------------ in-memory kv-store */

jest.mock('expo-sqlite/kv-store', () => {
  const map = new Map<string, string>();
  const Storage = {
    getItem: jest.fn(async (k: string) => (map.has(k) ? map.get(k)! : null)),
    setItem: jest.fn(async (k: string, v: string) => void map.set(k, v)),
    removeItem: jest.fn(async (k: string) => void map.delete(k)),
    getAllKeys: jest.fn(async () => [...map.keys()]),
    multiRemove: jest.fn(async (keys: string[]) => keys.forEach((k) => map.delete(k))),
    clear: jest.fn(async () => map.clear()),
    getItemSync: jest.fn((k: string) => (map.has(k) ? map.get(k)! : null)),
    setItemSync: jest.fn((k: string, v: string) => void map.set(k, v)),
    removeItemSync: jest.fn((k: string) => void map.delete(k)),
    getAllKeysSync: jest.fn(() => [...map.keys()]),
    clearSync: jest.fn(() => map.clear()),
    __map: map,
  };
  return { __esModule: true, default: Storage, Storage };
});

/* ------------------------------------------------------------------ React Native Firebase */

jest.mock('@react-native-firebase/app', () => {
  const app = { name: '[DEFAULT]', options: { projectId: 'demo-leta' } };
  return { __esModule: true, getApp: jest.fn(() => app), default: jest.fn(() => app) };
});

jest.mock('@react-native-firebase/app-check', () => {
  class ReactNativeFirebaseAppCheckProvider {
    configure = jest.fn();
  }
  return {
    __esModule: true,
    ReactNativeFirebaseAppCheckProvider,
    initializeAppCheck: jest.fn(async () => ({})),
    getToken: jest.fn(async () => ({ token: 'test-app-check' })),
  };
});

jest.mock('@react-native-firebase/auth', () => {
  const listeners = new Set<(mockUser: unknown) => void>();
  const auth: { currentUser: unknown } = { currentUser: null };
  return {
    __esModule: true,
    getAuth: jest.fn(() => auth),
    connectAuthEmulator: jest.fn(),
    onAuthStateChanged: jest.fn((_a: unknown, cb: (mockUser: unknown) => void) => {
      listeners.add(cb);
      cb(auth.currentUser);
      return () => listeners.delete(cb);
    }),
    signInWithEmailAndPassword: jest.fn(async () => ({ user: auth.currentUser })),
    createUserWithEmailAndPassword: jest.fn(async () => ({ user: auth.currentUser })),
    signOut: jest.fn(async () => undefined),
    updateProfile: jest.fn(async () => undefined),
    sendEmailVerification: jest.fn(async () => undefined),
    sendPasswordResetEmail: jest.fn(async () => undefined),
    reauthenticateWithCredential: jest.fn(async () => undefined),
    reload: jest.fn(async () => undefined),
    getIdTokenResult: jest.fn(async () => ({ claims: {}, token: 'test-token' })),
    EmailAuthProvider: { credential: jest.fn((email: string, password: string) => ({ email, password })) },
    __auth: auth,
    __listeners: listeners,
  };
});

jest.mock('@react-native-firebase/firestore', () => {
  const unsub = () => jest.fn();
  const ref = (kind: string) =>
    jest.fn((...args: unknown[]) => ({
      __kind: kind,
      path: args
        .filter((a) => typeof a === 'string')
        .join('/'),
      id: String(args.filter((a) => typeof a === 'string').slice(-1)[0] ?? 'auto-id'),
    }));
  const emptyQuerySnap = { docs: [], size: 0, empty: true, metadata: { fromCache: false }, forEach: () => undefined };
  const missingDocSnap = {
    id: 'missing',
    exists: () => false,
    data: () => undefined,
    metadata: { fromCache: false },
  };
  class Timestamp {
    seconds: number;
    nanoseconds: number;
    constructor(mockSeconds: number, mockNanoseconds: number) {
      this.seconds = mockSeconds;
      this.nanoseconds = mockNanoseconds;
    }
    static fromDate(d: Date) {
      return new Timestamp(Math.floor(d.getTime() / 1000), (d.getTime() % 1000) * 1e6);
    }
    static fromMillis(ms: number) {
      return new Timestamp(Math.floor(ms / 1000), (ms % 1000) * 1e6);
    }
    static now() {
      return Timestamp.fromMillis(Date.now());
    }
    toMillis() {
      return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6);
    }
    toDate() {
      return new Date(this.toMillis());
    }
  }
  const batch = () => ({
    set: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    commit: jest.fn(async () => undefined),
  });
  return {
    __esModule: true,
    getFirestore: jest.fn(() => ({ __firestore: true })),
    initializeFirestore: jest.fn(() => ({ __firestore: true })),
    connectFirestoreEmulator: jest.fn(),
    clearPersistence: jest.fn(async () => undefined),
    collection: ref('collection'),
    collectionGroup: ref('collectionGroup'),
    doc: ref('doc'),
    query: jest.fn((q: object, ...c: unknown[]) => ({ ...q, constraints: c })),
    where: jest.fn((...a: unknown[]) => ({ where: a })),
    orderBy: jest.fn((...a: unknown[]) => ({ orderBy: a })),
    limit: jest.fn((n: number) => ({ limit: n })),
    startAfter: jest.fn((...a: unknown[]) => ({ startAfter: a })),
    getDoc: jest.fn(async () => missingDocSnap),
    getDocs: jest.fn(async () => emptyQuerySnap),
    getDocsFromCache: jest.fn(async () => emptyQuerySnap),
    getDocsFromServer: jest.fn(async () => emptyQuerySnap),
    setDoc: jest.fn(async () => undefined),
    updateDoc: jest.fn(async () => undefined),
    addDoc: jest.fn(async () => ({ id: 'auto-id' })),
    deleteDoc: jest.fn(async () => undefined),
    runTransaction: jest.fn(async (_db: unknown, fn: (mockTx: unknown) => unknown) =>
      fn({ get: jest.fn(async () => missingDocSnap), set: jest.fn(), update: jest.fn(), delete: jest.fn() })
    ),
    onSnapshot: jest.fn(() => unsub()),
    writeBatch: jest.fn(batch),
    serverTimestamp: jest.fn(() => ({ __serverTimestamp: true })),
    deleteField: jest.fn(() => ({ __deleteField: true })),
    increment: jest.fn((n: number) => ({ __increment: n })),
    arrayUnion: jest.fn((...v: unknown[]) => ({ __arrayUnion: v })),
    arrayRemove: jest.fn((...v: unknown[]) => ({ __arrayRemove: v })),
    Timestamp,
  };
});

jest.mock('@react-native-firebase/functions', () => ({
  __esModule: true,
  getFunctions: jest.fn(() => ({ __functions: true })),
  connectFunctionsEmulator: jest.fn(),
  httpsCallable: jest.fn(() => jest.fn(async () => ({ data: {} }))),
}));

jest.mock('@react-native-firebase/crashlytics', () => ({
  __esModule: true,
  getCrashlytics: jest.fn(() => ({})),
  setCrashlyticsCollectionEnabled: jest.fn(async () => undefined),
  recordError: jest.fn(),
  log: jest.fn(),
  setUserId: jest.fn(async () => undefined),
}));

/* ------------------------------------------------------------------ Expo modules */

jest.mock('expo-notifications', () => ({
  __esModule: true,
  getPermissionsAsync: jest.fn(async () => ({ status: 'undetermined', granted: false, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'denied', granted: false, canAskAgain: true })),
  getDevicePushTokenAsync: jest.fn(async () => ({ type: 'android', data: 'test-fcm-token' })),
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  deleteNotificationChannelAsync: jest.fn(async () => undefined),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  getLastNotificationResponse: jest.fn(() => null),
  clearLastNotificationResponseAsync: jest.fn(async () => undefined),
  scheduleNotificationAsync: jest.fn(async () => 'notification-id'),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  cancelAllScheduledNotificationsAsync: jest.fn(async () => undefined),
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
  setBadgeCountAsync: jest.fn(async () => true),
  dismissAllNotificationsAsync: jest.fn(async () => undefined),
  AndroidImportance: { MIN: 1, LOW: 2, DEFAULT: 3, HIGH: 4, MAX: 5 },
  SchedulableTriggerInputTypes: { DATE: 'date', TIME_INTERVAL: 'timeInterval', DAILY: 'daily' },
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' },
}));

jest.mock('expo-secure-store', () => {
  const map = new Map<string, string>();
  return {
    __esModule: true,
    getItemAsync: jest.fn(async (k: string) => map.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, v: string) => void map.set(k, v)),
    deleteItemAsync: jest.fn(async (k: string) => void map.delete(k)),
    getItem: jest.fn((k: string) => map.get(k) ?? null),
    setItem: jest.fn((k: string, v: string) => void map.set(k, v)),
  };
});

jest.mock('@react-native-community/netinfo', () => require('@react-native-community/netinfo/jest/netinfo-mock.js'));

jest.mock('expo-web-browser', () => ({
  __esModule: true,
  openBrowserAsync: jest.fn(async () => ({ type: 'opened' })),
  dismissBrowser: jest.fn(),
  WebBrowserPresentationStyle: { AUTOMATIC: 'automatic', PAGE_SHEET: 'pageSheet' },
}));

jest.mock('expo-clipboard', () => ({
  __esModule: true,
  setStringAsync: jest.fn(async () => true),
  getStringAsync: jest.fn(async () => ''),
  hasStringAsync: jest.fn(async () => false),
}));

jest.mock('expo-system-ui', () => ({
  __esModule: true,
  setBackgroundColorAsync: jest.fn(async () => undefined),
  getBackgroundColorAsync: jest.fn(async () => null),
}));

jest.mock('expo-haptics', () => ({
  __esModule: true,
  impactAsync: jest.fn(async () => undefined),
  notificationAsync: jest.fn(async () => undefined),
  selectionAsync: jest.fn(async () => undefined),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));

jest.mock('expo-application', () => ({
  __esModule: true,
  nativeApplicationVersion: '1.0.0',
  nativeBuildVersion: '1',
  applicationId: 'repair.leta.app.dev',
  applicationName: 'Leta',
  getAndroidId: jest.fn(() => 'test-android-id'),
  getIosIdForVendorAsync: jest.fn(async () => 'test-idfv'),
}));

jest.mock('expo-device', () => ({
  __esModule: true,
  isDevice: false,
  brand: 'google',
  manufacturer: 'Google',
  modelName: 'sdk_gphone64_arm64',
  osName: 'Android',
  osVersion: '16',
  platformApiLevel: 36,
  deviceType: 1,
  DeviceType: { UNKNOWN: 0, PHONE: 1, TABLET: 2, DESKTOP: 3, TV: 4 },
}));

jest.mock('expo-localization', () => ({
  __esModule: true,
  getLocales: jest.fn(() => [{ languageTag: 'en-US', languageCode: 'en', regionCode: 'US' }]),
  getCalendars: jest.fn(() => [{ timeZone: 'America/New_York', uses24hourClock: false }]),
  locale: 'en-US',
  timezone: 'America/New_York',
}));

jest.mock('expo-crypto', () => {
  const nodeCrypto = require('crypto') as typeof import('crypto');
  return {
    __esModule: true,
    randomUUID: jest.fn(() => nodeCrypto.randomUUID()),
    getRandomBytes: jest.fn((n: number) => new Uint8Array(nodeCrypto.randomBytes(n))),
    digestStringAsync: jest.fn(async (_alg: string, data: string) => nodeCrypto.createHash('sha256').update(data).digest('hex')),
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    CryptoEncoding: { HEX: 'hex', BASE64: 'base64' },
  };
});

jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));

jest.mock('@react-native-community/datetimepicker', () => {
  const React = require('react') as typeof import('react');
  const { View } = require('react-native') as typeof import('react-native');
  const DateTimePicker = (props: object) => React.createElement(View, { testID: 'datetimepicker', ...props });
  return {
    __esModule: true,
    default: DateTimePicker,
    DateTimePickerAndroid: { open: jest.fn(), dismiss: jest.fn() },
  };
});

/* ------------------------------------------------------------------ hygiene */

beforeEach(() => {
  const kvMock = require('expo-sqlite/kv-store') as { Storage: { __map: Map<string, string> } };
  kvMock.Storage.__map.clear();
});
