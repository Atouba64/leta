/** Public surface of the notifications feature. Other features import only from here. */
export { NotificationsBridge } from './bridge';
export { ensurePushPermission, getPushPermissionState } from './permission';
export type { PushPermissionReason } from './permission';
