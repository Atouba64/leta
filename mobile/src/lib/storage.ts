/**
 * Key-value storage on expo-sqlite/kv-store (SQLite-backed, AsyncStorage-compatible, with sync variants).
 *
 * Key conventions (all keys start with `leta:`):
 *   leta:user:*   per-user data, wiped on sign-out (clearUserKeys)
 *   leta:guest:*  guest data (stores), migrated to the account at sign-in
 *   leta:*        device preferences and caches (theme, config cache, feed metadata, ...)
 *
 * Only non-sensitive data goes here. Never store pasted ticket text, passwords or tokens.
 */
import Storage from 'expo-sqlite/kv-store';

function parse<T>(raw: string | null, fallback: T): T {
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const kv = {
  async getString(key: string): Promise<string | null> {
    return Storage.getItem(key);
  },
  async setString(key: string, value: string): Promise<void> {
    await Storage.setItem(key, value);
  },
  async getJSON<T>(key: string, fallback: T): Promise<T> {
    return parse(await Storage.getItem(key), fallback);
  },
  async setJSON(key: string, value: unknown): Promise<void> {
    await Storage.setItem(key, JSON.stringify(value));
  },
  async remove(key: string): Promise<void> {
    await Storage.removeItem(key);
  },
  async keys(): Promise<string[]> {
    return Storage.getAllKeys();
  },
  getStringSync(key: string): string | null {
    return Storage.getItemSync(key);
  },
  setStringSync(key: string, value: string): void {
    Storage.setItemSync(key, value);
  },
  getJSONSync<T>(key: string, fallback: T): T {
    return parse(Storage.getItemSync(key), fallback);
  },
  setJSONSync(key: string, value: unknown): void {
    Storage.setItemSync(key, JSON.stringify(value));
  },
  removeSync(key: string): void {
    Storage.removeItemSync(key);
  },
};

export const USER_KEY_PREFIX = 'leta:user:';

/** Removes every per-user key (prefix `leta:user:`). Called on sign-out. */
export async function clearUserKeys(): Promise<void> {
  const keys = (await Storage.getAllKeys()).filter((k) => k.startsWith(USER_KEY_PREFIX));
  if (keys.length) await Storage.multiRemove(keys);
}
