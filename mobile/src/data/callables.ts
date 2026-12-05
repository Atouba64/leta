/**
 * Typed wrappers around the platform callables (functions/lib/platform, region us-east1).
 * Errors are AppError with bare codes ('failed-precondition', 'already-exists', ...) and the server's
 * `details`; show them with friendlyError(err, { context }).
 */
import { callFn } from '@/lib/firebase/functions';

import type { ApplicationStatus, ClientJobPayload, JobStatus } from './models';

export type ApplyToJobInput = { jobId: string; note?: string; availability?: string; rate?: number | null };
export type ApplyToJobResult = { applicationId: string };

export type UpdateApplicationInput = { applicationId: string; status: ApplicationStatus };
export type UpdateApplicationResult = { applicationId: string; status: ApplicationStatus };

export type ClientSaveJobsInput = { jobs: ClientJobPayload[]; publish: boolean };
export type ClientSaveJobsResult = {
  saved: { index: number; id: string; status: JobStatus }[];
  errors: { index: number; message: string; code?: string }[];
};

export type ClientJobActionName = 'publish' | 'close' | 'reopen' | 'delete';
export type ClientJobActionInput = { id: string; action: ClientJobActionName };
export type ClientJobActionResult = { id: string; status: JobStatus | 'deleted' };

export type DeleteMyAccountInput = { confirm: 'DELETE'; reason?: string; source: 'android' | 'ios' };
export type DeleteMyAccountResult = { status: 'deleted'; deletedAt: string; retained: string[] };

export type RegisterDeviceInput = {
  deviceId: string;
  provider: 'fcm';
  token: string;
  platform: 'android' | 'ios';
  appVersion: string;
  appBuild: number;
  osVersion?: string;
  deviceModel?: string;
  locale?: string;
  timezone?: string;
};
export type RegisterDeviceResult = { deviceId: string };

export type UnregisterDeviceInput = { deviceId: string };
export type UnregisterDeviceResult = { removed: boolean };

export function applyToJob(input: ApplyToJobInput): Promise<ApplyToJobResult> {
  return callFn<ApplyToJobInput, ApplyToJobResult>('applyToJob', input);
}

export function updateApplication(input: UpdateApplicationInput): Promise<UpdateApplicationResult> {
  return callFn<UpdateApplicationInput, UpdateApplicationResult>('updateApplication', input);
}

export function clientSaveJobs(input: ClientSaveJobsInput): Promise<ClientSaveJobsResult> {
  return callFn<ClientSaveJobsInput, ClientSaveJobsResult>('clientSaveJobs', input);
}

export function clientJobAction(input: ClientJobActionInput): Promise<ClientJobActionResult> {
  return callFn<ClientJobActionInput, ClientJobActionResult>('clientJobAction', input);
}

export function deleteMyAccount(input: DeleteMyAccountInput): Promise<DeleteMyAccountResult> {
  return callFn<DeleteMyAccountInput, DeleteMyAccountResult>('deleteMyAccount', input);
}

export function registerDevice(input: RegisterDeviceInput): Promise<RegisterDeviceResult> {
  return callFn<RegisterDeviceInput, RegisterDeviceResult>('registerDevice', input);
}

export function unregisterDevice(input: UnregisterDeviceInput): Promise<UnregisterDeviceResult> {
  return callFn<UnregisterDeviceInput, UnregisterDeviceResult>('unregisterDevice', input);
}
