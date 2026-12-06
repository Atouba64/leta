import * as Notifications from 'expo-notifications';
import { Linking, Platform } from 'react-native';

import { logError } from '@/lib/crash';
import { confirm } from '@/ui';

/**
 * Context-triggered OS push permission prompt with an in-app explainer.
 * Never called at app launch. Returns true when notification permission is granted.
 */
export type PushPermissionReason = 'job_alert' | 'application' | 'client_job' | 'inbox' | 'settings';

const REASON_COPY: Record<PushPermissionReason, { title: string; body: string }> = {
  job_alert: {
    title: 'Get notified about new 1099 matches?',
    body: 'We’ll alert you when new gigs match your saved search filters.',
  },
  application: {
    title: 'Turn on application updates?',
    body: 'Know right away when a client shortlists or hires you.',
  },
  client_job: {
    title: 'Turn on applicant alerts?',
    body: 'Get notified when technicians apply to your posted work orders.',
  },
  inbox: {
    title: 'Turn on Leta notifications?',
    body: 'Receive updates about jobs, applications, and support messages.',
  },
  settings: {
    title: 'Enable push notifications?',
    body: 'Get timely alerts for 1099 jobs, application updates, and support replies.',
  },
};

export async function getPushPermissionState(): Promise<{ granted: boolean; canAskAgain: boolean; status: string }> {
  try {
    const perm = await Notifications.getPermissionsAsync();
    return {
      granted: perm.granted || perm.status === 'granted',
      canAskAgain: perm.canAskAgain ?? true,
      status: String(perm.status),
    };
  } catch (e) {
    logError(e, 'notifications.getPermissions');
    return { granted: false, canAskAgain: false, status: 'undetermined' };
  }
}

export async function ensurePushPermission(opts: { reason: PushPermissionReason }): Promise<boolean> {
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted || current.status === 'granted') return true;

    const copy = REASON_COPY[opts.reason] ?? REASON_COPY.settings;
    if (!current.canAskAgain) {
      const open = await confirm({
        title: 'Notifications are turned off',
        message: 'Turn on notifications in your device settings so Leta can alert you when 1099 gigs or updates arrive.',
        confirmLabel: 'Open settings',
        cancelLabel: 'Not now',
      });
      if (open) {
        if (Platform.OS === 'ios') await Linking.openURL('app-settings:');
        else await Linking.openSettings();
      }
      return false;
    }

    const ok = await confirm({
      title: copy.title,
      message: copy.body,
      confirmLabel: 'Enable',
      cancelLabel: 'Not now',
    });
    if (!ok) return false;

    const req = await Notifications.requestPermissionsAsync();
    return req.granted || req.status === 'granted';
  } catch (e) {
    logError(e, 'notifications.ensurePushPermission');
    return false;
  }
}
