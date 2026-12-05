/**
 * Feature flags. Effective value = built && (remote config/mobile.features[name] ?? defaultOn).
 * Remote config can switch off anything built, or switch on something built-but-off; it can never enable code
 * that isn't in the binary (built: false).
 */
import { createContext, useContext, type ReactNode } from 'react';

import { useMobileConfig } from './config';

export type FlagName =
  | 'applyInLeta'
  | 'guidedApply'
  | 'savedSearches'
  | 'alertDeliveryAllPlans'
  | 'clientPosting'
  | 'clientPasteImport'
  | 'supportTickets'
  | 'pushNotifications'
  | 'followUpReminders'
  | 'contactAfterHire'
  | 'crashReporting'
  | 'onDemand'
  | 'googleSignIn'
  | 'ticketOcr'
  | 'shareTarget'
  | 'csvImport'
  | 'docUpload';

export const FLAGS: Record<FlagName, { built: boolean; defaultOn: boolean }> = {
  applyInLeta: { built: true, defaultOn: true },
  guidedApply: { built: true, defaultOn: true },
  savedSearches: { built: true, defaultOn: true },
  clientPosting: { built: true, defaultOn: true },
  clientPasteImport: { built: true, defaultOn: true },
  supportTickets: { built: true, defaultOn: true },
  followUpReminders: { built: true, defaultOn: true },
  crashReporting: { built: true, defaultOn: true },
  pushNotifications: { built: true, defaultOn: false },
  alertDeliveryAllPlans: { built: true, defaultOn: false },
  contactAfterHire: { built: true, defaultOn: false },
  onDemand: { built: false, defaultOn: false },
  googleSignIn: { built: false, defaultOn: false },
  ticketOcr: { built: false, defaultOn: false },
  shareTarget: { built: false, defaultOn: false },
  csvImport: { built: false, defaultOn: false },
  docUpload: { built: false, defaultOn: false },
};

export type FlagOverrides = Partial<Record<FlagName, boolean>>;

/** Pure flag resolution (exported for tests and non-React code). */
export function resolveFlag(
  name: FlagName,
  remote: Partial<Record<string, boolean>> | undefined | null,
  overrides?: FlagOverrides
): boolean {
  const def = FLAGS[name];
  if (!def?.built) return false;
  const o = overrides?.[name];
  if (typeof o === 'boolean') return o;
  const r = remote?.[name];
  return typeof r === 'boolean' ? r : def.defaultOn;
}

const OverridesContext = createContext<FlagOverrides | null>(null);

/** Test/QA overrides. Still can't enable a flag whose code isn't built. */
export function FlagOverridesProvider({ overrides, children }: { overrides: FlagOverrides; children: ReactNode }) {
  return <OverridesContext.Provider value={overrides}>{children}</OverridesContext.Provider>;
}

export function useFlag(name: FlagName): boolean {
  const { config } = useMobileConfig();
  const overrides = useContext(OverridesContext);
  return resolveFlag(name, config?.features, overrides ?? undefined);
}
