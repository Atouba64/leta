/**
 * Leta web app configuration (public — no secrets here).
 *
 * The Firebase web API key identifies the project; it is public by design. Access is
 * enforced by Firebase Auth + Firestore rules + Cloud Functions, never by hiding this key.
 */
export const APP_CONFIG = {
  firebase: {
    apiKey: 'AIzaSyAHbmsrUCRX2lKptFVSkSThbgZwUo7lnpw',
    authDomain: 'leta-e7d8d.firebaseapp.com',
    projectId: 'leta-e7d8d',
    storageBucket: 'leta-e7d8d.firebasestorage.app',
    messagingSenderId: '977631910626',
    appId: '1:977631910626:web:12188222e51bf9e4449cbb',
  },
  /** Cloud Functions v2 region for every callable. */
  functionsRegion: 'us-east1',
  /** Aggregator HTTP API base URL. Empty until services/aggregator is deployed → URL import is hidden. */
  aggregatorApiUrl: '',
  /** Show "Continue with Google" on the auth pages (enable once the provider is configured). */
  googleSignIn: false,
  /** When the public jobs query returns nothing (or Firestore is unreachable), show labeled sample listings. */
  useSampleJobsWhenEmpty: true,
  /** Stripe customer dashboard for staff (billing module link). */
  stripeDashboardUrl: 'https://dashboard.stripe.com/',
};

export default APP_CONFIG;
