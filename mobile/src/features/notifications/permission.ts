/**
 * Asks for push permission in context (never at launch). Seed: always resolves false. The notifications
 * unit implements the explainer + OS prompt and keeps this signature.
 */
export type PushPermissionReason = 'job_alert' | 'application' | 'client_job' | 'inbox' | 'settings';

export async function ensurePushPermission(_opts: { reason: PushPermissionReason }): Promise<boolean> {
  return false;
}
