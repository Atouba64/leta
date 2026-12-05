// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');
const prettierConfig = require('eslint-config-prettier/flat');

const FIREBASE_PATTERN = {
  group: ['@react-native-firebase/*', '@react-native-firebase/**'],
  message: 'use @/lib/firebase',
};
const FEATURE_PATTERN = {
  regex: '^@/features/[^/]+/(?!public$).+',
  message: 'cross-feature imports only via public.ts; use relative paths inside your own feature',
};

module.exports = defineConfig([
  expoConfig,
  prettierConfig,
  {
    ignores: ['dist/*', 'dist-android/*', 'android/*', 'ios/*', 'e2e/*', '.expo/*', 'coverage/*', 'node_modules/*'],
  },
  {
    rules: {
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-restricted-imports': ['error', { patterns: [FIREBASE_PATTERN, FEATURE_PATTERN] }],
    },
  },
  {
    files: ['src/lib/firebase/**', 'jest/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [FEATURE_PATTERN] }],
    },
  },
  {
    // Node scripts and config files.
    files: ['scripts/**', 'plugins/**', '*.config.js', 'metro.config.js', 'babel.config.js'],
    rules: { 'no-console': 'off' },
  },
]);
