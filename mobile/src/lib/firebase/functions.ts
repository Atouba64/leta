/**
 * Typed callable wrapper. All callables live in us-east1. Errors become AppError with the bare code
 * ('not-found', 'permission-denied', ...) and the server's `details`.
 */
import { httpsCallable } from '@react-native-firebase/functions';

import { toAppError } from '../errors';
import { functionsInstance } from './index';

export const CALLABLE_TIMEOUT_MS = 20_000;

export async function callFn<TReq, TRes>(name: string, data: TReq): Promise<TRes> {
  try {
    const fn = httpsCallable<TReq, TRes>(functionsInstance(), name, { timeout: CALLABLE_TIMEOUT_MS });
    const res = await fn(data);
    return res.data;
  } catch (e) {
    throw toAppError(e);
  }
}
