/**
 * App-wide error type and the user-facing message table (ported from website/assets/js/ui.js friendlyError,
 * without the web-only checkout/billing contexts: the app is consumption-only).
 */

export class AppError extends Error {
  code: string;
  details?: unknown;

  constructor(code: string, message?: string, details?: unknown) {
    super(message || code);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}

/** Strips React Native Firebase's "[code] " message prefix and Firebase SDK suffixes. */
function cleanMessage(msg: unknown): string {
  return String(msg ?? '')
    .replace(/^\[[a-z-]+\/[a-z-]+\]\s*/i, '')
    .replace(/^Firebase(Error)?:\s*/i, '')
    .replace(/\s*\((?:auth|functions|firestore)\/[a-z-]+\)\.?$/i, '')
    .trim();
}

/**
 * Normalises anything thrown into an AppError.
 * - `functions/` and `firestore/` code prefixes are stripped (`permission-denied`, `not-found`, ...);
 * - `auth/` codes are kept as-is (`auth/invalid-credential`), matching the web table.
 */
export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  const anyE = (e ?? {}) as { code?: unknown; message?: unknown; details?: unknown; userInfo?: { details?: unknown } };
  let code = typeof anyE.code === 'string' && anyE.code ? anyE.code.toLowerCase() : 'unknown';
  code = code.replace(/^(functions|firestore)\//, '');
  const message = cleanMessage(anyE.message ?? (typeof e === 'string' ? e : ''));
  const details = anyE.details ?? anyE.userInfo?.details;
  const err = new AppError(code, message || code, details);
  if (e instanceof Error && e.stack) err.stack = e.stack;
  return err;
}

const AUTH_MESSAGES: Record<string, string> = {
  'auth/invalid-credential': 'Email or password is incorrect.',
  'auth/invalid-login-credentials': 'Email or password is incorrect.',
  'auth/wrong-password': 'Email or password is incorrect.',
  'auth/user-not-found': 'No account uses that email. Check it or create an account.',
  'auth/email-already-in-use': 'An account already exists for this email. Sign in instead, or reset your password.',
  'auth/weak-password': 'Choose a stronger password — at least 8 characters.',
  'auth/invalid-email': 'That email address doesn’t look right.',
  'auth/missing-email': 'Enter your email address.',
  'auth/missing-password': 'Enter your password.',
  'auth/too-many-requests': 'Too many attempts. Wait a minute and try again, or reset your password.',
  'auth/network-request-failed': 'Can’t reach the sign-in service. Check your connection and try again.',
  'auth/user-disabled': 'This account has been disabled. Contact support if you think this is a mistake.',
  'auth/operation-not-allowed': 'This sign-in method isn’t enabled yet.',
  'auth/requires-recent-login': 'Please sign in again to continue.',
  'auth/expired-action-code': 'This link has expired. Request a new one.',
  'auth/invalid-action-code': 'This link is invalid or was already used.',
  'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'Sign-in isn’t configured in this build yet.',
  'auth/configuration-not-found':
    'Accounts aren’t switched on yet — we’re finishing setup. Please try again soon or contact support.',
  'auth/admin-restricted-operation': 'New sign-ups are paused right now. Please try again soon or contact support.',
};

export type ErrorContext = 'generic' | 'auth' | 'save' | 'apply';

/** The server's own message, unless it is just a status code ("not-found", "NOT_FOUND", the error's code). */
function serverText(err: { message?: unknown }, code: string): string {
  const m = cleanMessage(err?.message);
  if (!m || /^(internal|not-found|unknown|unavailable)$/i.test(m)) return '';
  const lower = m.toLowerCase();
  if (lower === code || lower === code.replace(/^[a-z]+\//, '') || /^[A-Z_]+$/.test(m)) return '';
  return m;
}

/**
 * Human message for Firebase Auth / Functions / Firestore errors (and AppErrors).
 * Contexts:
 *   generic — default table;
 *   auth    — sign-in screens: unknown failures read "Sign-in failed";
 *   save    — writes/callables that save data;
 *   apply   — applyToJob.
 */
export function friendlyError(err: unknown, { context = 'generic' }: { context?: ErrorContext } = {}): string {
  const e = (err ?? {}) as { code?: unknown; message?: unknown };
  const code = String(e.code ?? '').toLowerCase();
  if (AUTH_MESSAGES[code]) return AUTH_MESSAGES[code];
  const bare = code.replace(/^(functions|firestore)\//, '');
  const serverMsg = serverText(e, code);

  if (context === 'apply') {
    if (bare === 'already-exists') return serverMsg || 'You already applied to this job.';
    if (bare === 'failed-precondition') return serverMsg || 'This job isn’t taking applications right now.';
    if (bare === 'not-found') return serverMsg || 'This job is no longer available.';
  }

  switch (bare) {
    case 'unauthenticated':
      return 'Please sign in to continue.';
    case 'permission-denied':
      return serverMsg && !/missing or insufficient permissions/i.test(serverMsg)
        ? serverMsg
        : 'You don’t have permission to do that.';
    case 'invalid-argument':
    case 'failed-precondition':
    case 'already-exists':
    case 'resource-exhausted':
    case 'out-of-range':
      return (
        serverMsg ||
        (bare === 'resource-exhausted' ? 'You’ve reached your plan’s limit.' : 'That request couldn’t be completed.')
      );
    case 'not-found':
      return serverMsg || 'That item no longer exists.';
    case 'unavailable':
    case 'deadline-exceeded':
      return context === 'save'
        ? 'Couldn’t save because Leta can’t be reached. Check your connection and try again.'
        : 'Can’t reach Leta right now. Check your connection and try again.';
    case 'internal':
    case 'unimplemented':
      return 'This feature isn’t live yet, or our servers hit a snag. Please try again later.';
    case 'cancelled':
      return 'The request was cancelled.';
    default:
      if (code.startsWith('auth/') || context === 'auth') return 'Sign-in failed. Please try again.';
      return serverMsg || 'Something went wrong. Please try again.';
  }
}
