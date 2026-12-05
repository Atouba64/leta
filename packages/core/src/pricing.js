/**
 * Plans, prices and feature entitlements — the implementation side of monetization/.
 * Prices are display values; Stripe Price IDs live in Cloud Functions env (STRIPE_PRICE_*).
 *
 * Entitlements doc (written only by the Stripe webhook): entitlements/{uid}
 *   { plan: 'free'|'pro'|'business'|'bid_desk', status, currentPeriodEnd, verified: bool, addOns: [] }
 */

export const PLANS = {
  tech_free: { id: 'tech_free', audience: 'technician', name: 'Free', price: 0, interval: null },
  tech_pro_monthly: { id: 'tech_pro_monthly', audience: 'technician', name: 'Pro', price: 12, interval: 'month', grants: 'pro', stripePriceEnv: 'STRIPE_PRICE_TECH_PRO_MONTHLY', mode: 'subscription' },
  tech_pro_yearly: { id: 'tech_pro_yearly', audience: 'technician', name: 'Pro (yearly)', price: 99, interval: 'year', grants: 'pro', stripePriceEnv: 'STRIPE_PRICE_TECH_PRO_YEARLY', mode: 'subscription' },
  client_free: { id: 'client_free', audience: 'client', name: 'Post free', price: 0, interval: null },
  client_boost: { id: 'client_boost', audience: 'client', name: 'Boost a job', price: 29, interval: null, grants: 'boost', stripePriceEnv: 'STRIPE_PRICE_CLIENT_BOOST', mode: 'payment', boostDays: 14 },
  client_business_monthly: { id: 'client_business_monthly', audience: 'client', name: 'Business', price: 79, interval: 'month', grants: 'business', stripePriceEnv: 'STRIPE_PRICE_CLIENT_BUSINESS_MONTHLY', mode: 'subscription' },
  bid_desk_monthly: { id: 'bid_desk_monthly', audience: 'business', name: 'Government Bid Desk', price: 49, interval: 'month', grants: 'bid_desk', stripePriceEnv: 'STRIPE_PRICE_BID_DESK_MONTHLY', mode: 'subscription' },
  verified_badge: { id: 'verified_badge', audience: 'technician', name: 'Leta Verified', price: 39, interval: null, grants: 'verified_review', stripePriceEnv: 'STRIPE_PRICE_VERIFIED_BADGE', mode: 'payment' },
};

export const CHECKOUT_PLAN_IDS = Object.values(PLANS).filter((p) => p.stripePriceEnv).map((p) => p.id);

/** Feature → plans that unlock it. `free` features need no entry. */
export const FEATURES = {
  'tracker.unlimited': ['pro'],
  'alerts.instant': ['pro', 'bid_desk'],
  'calculator.history': ['pro'],
  'dispatch.priority': ['pro'],
  'jobs.unlimitedActive': ['business'],
  'jobs.bulkImport': ['business'],
  'jobs.teamSeats': ['business'],
  'bids.curatedAlerts': ['bid_desk'],
};

export const FREE_LIMITS = {
  trackerItems: 10,
  savedSearches: 1,
  clientActiveJobs: 1,
  importRowsPerBatch: 25,
};

/** Subscription statuses that grant features. past_due does not (monetization/01-technician-pro.md). */
const GRANTING_STATUSES = ['active', 'trialing'];

export function activePlans(entitlements) {
  if (!entitlements) return [];
  const plans = new Set();
  const live = GRANTING_STATUSES.includes(entitlements.status);
  const notExpired = !entitlements.currentPeriodEnd || new Date(entitlements.currentPeriodEnd) > new Date();
  if (entitlements.plan && entitlements.plan !== 'free' && live && notExpired) plans.add(entitlements.plan);
  for (const addOn of entitlements.addOns || []) {
    if (!addOn?.plan || (addOn.until && new Date(addOn.until) <= new Date())) continue;
    // A secondary subscription (written by the Stripe webhook with its subscriptionId) follows the
    // same rule as the primary plan: past_due — or a status we can't find — turns its features off
    // until payment succeeds. One-off add-ons (boosts, verified review) have no subscriptionId.
    if (addOn.subscriptionId) {
      const status = addOn.status ?? entitlements.subscriptions?.[addOn.subscriptionId]?.status;
      if (!GRANTING_STATUSES.includes(status)) continue;
    }
    plans.add(addOn.plan);
  }
  return [...plans];
}

export function hasFeature(entitlements, feature) {
  const needed = FEATURES[feature];
  if (!needed) return true;
  const plans = activePlans(entitlements);
  return needed.some((p) => plans.includes(p));
}

export function limitFor(entitlements, limit) {
  const plans = activePlans(entitlements);
  if (limit === 'trackerItems' && plans.includes('pro')) return Infinity;
  if (limit === 'savedSearches' && (plans.includes('pro') || plans.includes('bid_desk'))) return 25;
  if (limit === 'clientActiveJobs' && plans.includes('business')) return Infinity;
  if (limit === 'importRowsPerBatch' && plans.includes('business')) return 500;
  return FREE_LIMITS[limit] ?? 0;
}

export function formatPrice(plan) {
  if (!plan || plan.price === 0) return 'Free';
  const suffix = plan.interval === 'month' ? '/mo' : plan.interval === 'year' ? '/yr' : '';
  return `$${plan.price}${suffix}`;
}
