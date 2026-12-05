/**
 * Firebase Auth email lookup for alert digests (Identity Toolkit REST, no firebase-admin).
 *
 * Digests go to the address the user signs in with — never users/{uid}.email, which the owner
 * can edit freely (firestore.rules), so trusting it would let anyone aim Leta mail at any inbox.
 *
 *   POST https://identitytoolkit.googleapis.com/v1/projects/{projectId}/accounts:lookup
 *        { localId: [uid, …] }  (≤ 100 per request)  →  { users: [{ localId, email, disabled, … }] }
 *
 * Production: the same OAuth token the FirestoreClient uses. The aggregator's service account
 * needs `firebaseauth.users.get` (roles/firebaseauth.viewer) and the token needs the
 * cloud-platform (or identitytoolkit) scope; without either the call fails and processAlerts
 * sends no email at all (fail closed).
 * Emulator: http://$FIREBASE_AUTH_EMULATOR_HOST/identitytoolkit.googleapis.com/v1/… with
 * "Authorization: Bearer owner" (admin access on the Auth emulator).
 */
import { fetchJson } from '../util/http.js';

export const IDENTITY_TOOLKIT_URL = 'https://identitytoolkit.googleapis.com/v1';
const LOOKUP_CHUNK = 100;

/**
 * @param {object} opts
 * @param {string} opts.projectId
 * @param {string} [opts.authEmulatorHost]  host:port of the Auth emulator (emulator mode)
 * @param {{ getToken(): Promise<string|null> }} [opts.tokenProvider]
 * @param {typeof fetch} [opts.fetchImpl]
 * @returns {(uids: string[]) => Promise<Map<string, string>>} uid → email, only for enabled
 *   accounts that have an email; unknown uids are simply absent. Throws if the lookup fails.
 */
export function authEmailLookup({ projectId, authEmulatorHost = '', tokenProvider = null, fetchImpl = globalThis.fetch } = {}) {
  if (!projectId) throw new Error('authEmailLookup: projectId is required');
  const base = authEmulatorHost ? `http://${authEmulatorHost}/identitytoolkit.googleapis.com/v1` : IDENTITY_TOOLKIT_URL;
  const url = `${base}/projects/${encodeURIComponent(projectId)}/accounts:lookup`;

  return async function lookupAuthEmails(uids) {
    const out = new Map();
    const unique = [...new Set((uids || []).filter((u) => typeof u === 'string' && u))];
    if (!unique.length) return out;
    let authorization = 'Bearer owner';
    if (!authEmulatorHost) {
      const token = await tokenProvider?.getToken?.();
      if (!token) throw new Error('no Google access token for the Firebase Auth lookup');
      authorization = `Bearer ${token}`;
    }
    for (let i = 0; i < unique.length; i += LOOKUP_CHUNK) {
      const { json } = await fetchJson(url, {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ localId: unique.slice(i, i + LOOKUP_CHUNK) }),
        timeoutMs: 10_000,
        retries: 1,
        fetchImpl,
      });
      for (const user of json?.users || []) {
        if (!user?.localId || user.disabled === true) continue;
        if (typeof user.email === 'string' && user.email.includes('@')) out.set(user.localId, user.email);
      }
    }
    return out;
  };
}

/**
 * The default lookup for a FirestoreClient: same project, same token provider. When the client
 * talks to the Firestore emulator, the Auth emulator from FIREBASE_AUTH_EMULATOR_HOST is used;
 * without it the lookup fails (so no email is sent from an emulator run by accident).
 */
export function defaultAuthEmailLookup(fs, env = process.env) {
  if (fs.emulatorHost) {
    const authEmulatorHost = env.FIREBASE_AUTH_EMULATOR_HOST || '';
    if (!authEmulatorHost) {
      return async () => {
        throw new Error('FIREBASE_AUTH_EMULATOR_HOST is not set (Firestore emulator in use)');
      };
    }
    return authEmailLookup({ projectId: fs.projectId, authEmulatorHost, fetchImpl: fs.fetchImpl });
  }
  return authEmailLookup({ projectId: fs.projectId, tokenProvider: fs.tokenProvider, fetchImpl: fs.fetchImpl });
}
