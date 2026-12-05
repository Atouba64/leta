/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo/android',
  setupFilesAfterEnv: ['<rootDir>/jest/setup.ts'],
  // ../packages/core is compiled by babel too; its helpers (@babel/runtime) resolve from mobile/node_modules.
  modulePaths: ['<rootDir>/node_modules'],
  moduleNameMapper: {
    '^@leta/core$': '<rootDir>/../packages/core/src/index.js',
    '^@leta/core/(.*)$': '<rootDir>/../packages/core/src/$1',
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  // jest-expo's list (prefix matches, so `react-native` covers react-native-*, `expo` covers expo-*), plus
  // React Native Firebase and FlashList.
  transformIgnorePatterns: [
    '/node_modules/(?!(.pnpm|react-native|@react-native|@react-native-community|@react-native-firebase|expo|@expo|@expo-google-fonts|react-navigation|@react-navigation|@sentry/react-native|native-base|standard-navigation|@shopify/flash-list))',
    '/node_modules/react-native-reanimated/plugin/',
    '/node_modules/@react-native/babel-preset/',
  ],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/e2e/', '<rootDir>/android/', '<rootDir>/ios/', '<rootDir>/scripts/'],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/**/__tests__/**', '!src/app/**'],
};
