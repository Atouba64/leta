#!/usr/bin/env node
/**
 * Runs ./gradlew (in mobile/android) with the upload-key signing values injected as
 * ORG_GRADLE_PROJECT_android.injected.signing.* environment variables. Used by build-android-release.sh.
 * LETA_SIGN_MODE: props (LETA_SIGNING_PROPERTIES file) | env (ANDROID_UPLOAD_*) | none (debug signing).
 * Values are never printed or passed on a command line.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mobileDir = process.env.LETA_MOBILE_DIR ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const mode = process.env.LETA_SIGN_MODE ?? 'none';
const env = { ...process.env };
const fail = (msg) => {
  console.error(`run-gradle-signed: ${msg}`);
  process.exit(1);
};

let signing = null;
if (mode === 'props') {
  const file = process.env.LETA_SIGNING_PROPERTIES;
  const props = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) props[m[1]] = m[2];
  }
  let storeFile = props.storeFile ?? '';
  if (storeFile.startsWith('~/')) storeFile = path.join(os.homedir(), storeFile.slice(2));
  else if (storeFile && !path.isAbsolute(storeFile)) storeFile = path.resolve(path.dirname(file), storeFile);
  signing = { storeFile, storePassword: props.storePassword, keyAlias: props.keyAlias, keyPassword: props.keyPassword };
} else if (mode === 'env') {
  signing = {
    storeFile: env.ANDROID_UPLOAD_KEYSTORE,
    storePassword: env.ANDROID_UPLOAD_KEYSTORE_PASSWORD,
    keyAlias: env.ANDROID_UPLOAD_KEY_ALIAS,
    keyPassword: env.ANDROID_UPLOAD_KEY_PASSWORD,
  };
}
if (signing) {
  for (const [k, v] of Object.entries(signing)) if (!v) fail(`signing value ${k} is missing`);
  if (!fs.existsSync(signing.storeFile)) fail('keystore file not found');
  if (path.resolve(signing.storeFile).startsWith(path.resolve(mobileDir) + path.sep)) fail('the keystore must live outside the repo');
  env['ORG_GRADLE_PROJECT_android.injected.signing.store.file'] = signing.storeFile;
  env['ORG_GRADLE_PROJECT_android.injected.signing.store.password'] = signing.storePassword;
  env['ORG_GRADLE_PROJECT_android.injected.signing.key.alias'] = signing.keyAlias;
  env['ORG_GRADLE_PROJECT_android.injected.signing.key.password'] = signing.keyPassword;
  console.log('run-gradle-signed: upload-key signing injected');
} else {
  console.log('run-gradle-signed: no injected signing (debug key)');
}
const r = spawnSync('./gradlew', process.argv.slice(2), { cwd: path.join(mobileDir, 'android'), env, stdio: 'inherit' });
process.exit(r.status ?? 1);
