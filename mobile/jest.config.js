/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo/android',
  setupFilesAfterEnv: ['<rootDir>/jest/setup.ts'],
  moduleNameMapper: {
    '^@leta/core$': '<rootDir>/../packages/core/src/index.js',
    '^@leta/core/(.*)$': '<rootDir>/../packages/core/src/$1',
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|@react-native-firebase/.*|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|expo-.*|expo-router|@shopify/flash-list|react-native-reanimated|react-native-worklets|react-navigation|@react-navigation/.*|@sentry/react-native|native-base|react-native-svg))',
  ],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/e2e/', '<rootDir>/android/', '<rootDir>/ios/', '<rootDir>/scripts/'],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/**/__tests__/**', '!src/app/**'],
};
