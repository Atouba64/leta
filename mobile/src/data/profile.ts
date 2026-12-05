/**
 * Writes to the signed-in user's own users/{uid} doc. Create must satisfy the `validNewUser` rule (role in the
 * allowed set, no protected keys, no tenantId); updates are limited to an allow-list and validated here so the
 * rules never have to reject them.
 */
import { SKILLS, US_STATES } from '@leta/core';

import { TERMS_VERSION } from '@/lib/config';
import { AppError } from '@/lib/errors';
import { db, doc, serverTimestamp, setDoc, updateDoc } from '@/lib/firebase';
import { currentUser } from '@/lib/firebase/auth';

import type { NotificationCategory, UserProfile } from './models';

export type NewProfileRole = 'field_tech' | 'customer';

export type ProfilePatch = Partial<
  Pick<
    UserProfile,
    | 'displayName'
    | 'phone'
    | 'state'
    | 'city'
    | 'zip'
    | 'radiusMiles'
    | 'skills'
    | 'certifications'
    | 'bio'
    | 'companyName'
    | 'notificationPrefs'
  >
>;

export const PROFILE_PATCH_KEYS = [
  'displayName',
  'phone',
  'state',
  'city',
  'zip',
  'radiusMiles',
  'skills',
  'certifications',
  'bio',
  'companyName',
  'notificationPrefs',
] as const;

export const PROFILE_LIMITS = {
  displayName: 120,
  phone: 30,
  city: 80,
  bio: 1000,
  companyName: 120,
  certifications: 20,
  certificationLength: 80,
  radiusMilesMax: 500,
} as const;

const SKILL_IDS: ReadonlySet<string> = new Set((SKILLS as { id: string }[]).map((s) => s.id));
const STATE_CODES: ReadonlySet<string> = new Set(Object.keys(US_STATES as Record<string, string>));

function invalid(field: string, message: string): AppError {
  return new AppError('invalid-argument', message, { field });
}

function requireUid(): string {
  const user = currentUser();
  if (!user) throw new AppError('unauthenticated', 'Sign in first.');
  return user.uid;
}

function str(field: string, v: unknown, max: number, opts: { nullable: boolean; required?: boolean }): string | null {
  if (v === null || v === undefined) {
    if (opts.nullable) return null;
    throw invalid(field, `${field} is required.`);
  }
  if (typeof v !== 'string') throw invalid(field, `${field} must be text.`);
  const s = v.trim();
  if (!s) {
    if (opts.required) throw invalid(field, `${field} is required.`);
    return opts.nullable ? null : '';
  }
  if (s.length > max) throw invalid(field, `${field} must be ${max} characters or fewer.`);
  return s;
}

/**
 * Validates and normalises a profile patch (exported for tests). Throws AppError('invalid-argument', …,
 * { field }) on an unknown key or a bad value. Always adds `updatedAt`.
 */
export function sanitizeProfilePatch(patch: ProfilePatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(patch)) {
    if (!(PROFILE_PATCH_KEYS as readonly string[]).includes(key)) {
      throw invalid(key, `${key} can’t be changed here.`);
    }
  }
  const p = patch as Record<string, unknown>;
  if ('displayName' in p) out.displayName = str('displayName', p.displayName, PROFILE_LIMITS.displayName, { nullable: false, required: true });
  if ('phone' in p) out.phone = str('phone', p.phone, PROFILE_LIMITS.phone, { nullable: true });
  if ('city' in p) out.city = str('city', p.city, PROFILE_LIMITS.city, { nullable: true });
  if ('bio' in p) out.bio = str('bio', p.bio, PROFILE_LIMITS.bio, { nullable: false }) ?? '';
  if ('companyName' in p) out.companyName = str('companyName', p.companyName, PROFILE_LIMITS.companyName, { nullable: true });
  if ('state' in p) {
    const s = str('state', p.state, 2, { nullable: true });
    if (s !== null && !STATE_CODES.has(s.toUpperCase())) throw invalid('state', 'Choose a US state.');
    out.state = s === null ? null : s.toUpperCase();
  }
  if ('zip' in p) {
    const z = p.zip === null || p.zip === undefined ? '' : String(p.zip).trim();
    if (z && !/^\d{5}$/.test(z)) throw invalid('zip', 'ZIP code must be 5 digits.');
    out.zip = z || null;
  }
  if ('radiusMiles' in p) {
    const r = p.radiusMiles;
    if (typeof r !== 'number' || !Number.isFinite(r) || r < 1 || r > PROFILE_LIMITS.radiusMilesMax) {
      throw invalid('radiusMiles', `Radius must be between 1 and ${PROFILE_LIMITS.radiusMilesMax} miles.`);
    }
    out.radiusMiles = Math.round(r);
  }
  if ('skills' in p) {
    if (!Array.isArray(p.skills)) throw invalid('skills', 'skills must be a list.');
    const skills = [...new Set(p.skills.map((s) => String(s).trim()))].filter(Boolean);
    const unknown = skills.find((s) => !SKILL_IDS.has(s));
    if (unknown) throw invalid('skills', `Unknown skill: ${unknown}`);
    out.skills = skills;
  }
  if ('certifications' in p) {
    if (!Array.isArray(p.certifications)) throw invalid('certifications', 'certifications must be a list.');
    const certs: string[] = [];
    const seen = new Set<string>();
    for (const c of p.certifications) {
      const s = typeof c === 'string' ? c.trim() : '';
      if (!s || seen.has(s.toLowerCase())) continue;
      if (s.length > PROFILE_LIMITS.certificationLength) {
        throw invalid('certifications', `Each certification must be ${PROFILE_LIMITS.certificationLength} characters or fewer.`);
      }
      seen.add(s.toLowerCase());
      certs.push(s);
    }
    if (certs.length > PROFILE_LIMITS.certifications) {
      throw invalid('certifications', `Add up to ${PROFILE_LIMITS.certifications} certifications.`);
    }
    out.certifications = certs;
  }
  if ('notificationPrefs' in p) {
    const prefs = p.notificationPrefs;
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw invalid('notificationPrefs', 'Invalid notification settings.');
    const clean: Partial<Record<NotificationCategory, boolean>> = {};
    for (const [k, v] of Object.entries(prefs)) {
      if (typeof v !== 'boolean') throw invalid('notificationPrefs', 'Invalid notification settings.');
      clean[k as NotificationCategory] = v;
    }
    out.notificationPrefs = clean;
  }
  return out;
}

/**
 * Creates users/{uid} for a new account (sign-up / complete-profile). Awaits the server: the session waits
 * for this doc and the role claim that the syncUserRoleClaims trigger derives from it.
 */
export async function createMyProfile(input: { role: NewProfileRole; displayName: string; email: string }): Promise<void> {
  const uid = requireUid();
  if (input.role !== 'field_tech' && input.role !== 'customer') throw invalid('role', 'Choose how you’ll use Leta.');
  const displayName = str('displayName', input.displayName, PROFILE_LIMITS.displayName, { nullable: false, required: true });
  const email = str('email', input.email, 254, { nullable: false, required: true });
  await setDoc(doc(db, 'users', uid), {
    role: input.role,
    email,
    displayName,
    termsAcceptedAt: serverTimestamp(),
    termsVersion: TERMS_VERSION,
    createdAt: serverTimestamp(),
  });
}

const WRITE_ACK_BUDGET_MS = 10_000;

/**
 * Updates the allow-listed profile fields. Throws AppError('invalid-argument', …, { field }) on bad input.
 * Resolves when the server acknowledges, or after 10 s when the write is still queued (offline): Firestore
 * keeps it and the session's live profile already reflects it.
 */
export async function updateMyProfile(patch: ProfilePatch): Promise<void> {
  const uid = requireUid();
  const data = sanitizeProfilePatch(patch);
  const write = updateDoc(doc(db, 'users', uid), { ...data, updatedAt: serverTimestamp() });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      write,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, WRITE_ACK_BUDGET_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
