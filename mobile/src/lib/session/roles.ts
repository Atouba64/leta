/**
 * Role resolution, identical to the web (website/assets/js/session.js):
 *   1. claims `staff` / `staff_inactive` win;
 *   2. otherwise any other known claims role, except the legacy `admin`, `employee` and `support`;
 *   3. otherwise users/{uid}.role.
 * v1 of the app supports `field_tech` and `customer`; other roles see the "use the web" screen.
 */
import type { Href } from 'expo-router';

import { home } from '../routes';

export type AppRole = 'field_tech' | 'customer' | 'remote_tech' | 'partner_dispatcher' | 'staff' | 'staff_inactive';

export const APP_ROLES: readonly AppRole[] = [
  'field_tech',
  'customer',
  'remote_tech',
  'partner_dispatcher',
  'staff',
  'staff_inactive',
];
const LEGACY_CLAIM_ROLES = new Set(['admin', 'employee', 'support']);

export function isAppRole(v: unknown): v is AppRole {
  return typeof v === 'string' && (APP_ROLES as readonly string[]).includes(v);
}

export function resolveRole(claimsRole: unknown, profileRole: unknown): AppRole | null {
  if (claimsRole === 'staff' || claimsRole === 'staff_inactive') return claimsRole;
  if (typeof claimsRole === 'string' && !LEGACY_CLAIM_ROLES.has(claimsRole) && isAppRole(claimsRole)) {
    return claimsRole;
  }
  return isAppRole(profileRole) ? profileRole : null;
}

/** True for the roles the v1 app supports (technician and client). */
export function isSupportedRole(role: AppRole | null | undefined): role is 'field_tech' | 'customer' {
  return role === 'field_tech' || role === 'customer';
}

export function isStaffRole(role: AppRole | null | undefined): boolean {
  return role === 'staff' || role === 'staff_inactive';
}

/** Landing route for a role: technician (and guest) → /jobs, client → /client, others → /unsupported. */
export function roleHome(role: AppRole | null | undefined): Href {
  return home(role ?? null);
}
