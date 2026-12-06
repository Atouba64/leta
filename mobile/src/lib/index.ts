/**
 * Convenience barrel for src/lib. Firebase lives in '@/lib/firebase' and '@/lib/firebase/auth' (import those
 * directly). Route builders are exported as the `routes` object only (e.g. routes.signIn) to avoid clashing
 * with the auth helpers of the same name.
 */
export * from './config';
export * from './crash';
export * from './deeplinks';
export * from './errors';
export * from './flags';
export * from './format';
export * from './links';
export * from './net';
export { routes, toPath, withQuery } from './routes';
export type { FieldWorkspaceParams, JobsParams, NegotiateParams, SupportNewParams, TrackerItemParams } from './routes';
export * from './session';
export * from './storage';
