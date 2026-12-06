/**
 * External links. Every URL goes through core safeUrl and must be https (Custom Tabs / SFSafariViewController,
 * never a WebView). mailto: is allowed only to SUPPORT_EMAIL.
 */
import { safeUrl } from '@leta/core';
import * as Clipboard from 'expo-clipboard';
import * as WebBrowser from 'expo-web-browser';
import { Appearance, Linking, Share } from 'react-native';

import { palettes } from '@/theme/tokens';
import { showToast } from '@/ui/toast';

import { SUPPORT_EMAIL } from './config';
import { logError } from './crash';
import { kv } from './storage';

function currentPalette() {
  let pref: string | null = null;
  try {
    pref = kv.getStringSync('leta:theme');
  } catch {
    pref = null;
  }
  const scheme = pref === 'light' || pref === 'dark' ? pref : Appearance.getColorScheme() === 'dark' ? 'dark' : 'light';
  return palettes[scheme];
}

function isSupportMailto(url: string): boolean {
  const m = /^mailto:([^?]+)(\?.*)?$/i.exec(url.trim());
  if (!m) return false;
  try {
    return decodeURIComponent(m[1]).toLowerCase() === SUPPORT_EMAIL;
  } catch {
    return false;
  }
}

/** Opens an https URL in an in-app browser tab (or a support mailto:). Returns false when refused. */
export async function openExternal(url: string | null | undefined): Promise<boolean> {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (raw && isSupportMailto(raw)) {
    try {
      await Linking.openURL(raw);
      return true;
    } catch (e) {
      logError(e, 'links.mailto');
      showToast({ message: `Email us at ${SUPPORT_EMAIL}`, tone: 'info' });
      return false;
    }
  }
  const safe = safeUrl(raw) as string | null;
  if (!safe || !safe.startsWith('https://')) {
    showToast({ message: 'That link can’t be opened', tone: 'warning' });
    return false;
  }
  const c = currentPalette();
  try {
    await WebBrowser.openBrowserAsync(safe, {
      toolbarColor: c.surface,
      secondaryToolbarColor: c.surface,
      controlsColor: c.accent,
      enableBarCollapsing: true,
      showTitle: true,
    });
    return true;
  } catch (e) {
    logError(e, 'links.openExternal');
    try {
      await Linking.openURL(safe);
      return true;
    } catch {
      showToast({ message: 'That link can’t be opened', tone: 'warning' });
      return false;
    }
  }
}

/** Public web link for a job (opens the job on leta.repair, or in the app via App Links). */
export function jobShareUrl(id: string): string {
  return `https://leta.repair/jobs.html#job=${encodeURIComponent(id)}`;
}

export async function shareJob(job: { id: string; title: string }): Promise<void> {
  try {
    await Share.share({ message: `${job.title} — ${jobShareUrl(job.id)}` });
  } catch (e) {
    logError(e, 'links.shareJob');
  }
}

/** Opens the mail app addressed to support. */
export async function mailSupport(subject: string, body?: string): Promise<boolean> {
  const q = [`subject=${encodeURIComponent(subject)}`];
  if (body) q.push(`body=${encodeURIComponent(body)}`);
  const url = `mailto:${SUPPORT_EMAIL}?${q.join('&')}`;
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    showToast({ message: `Email us at ${SUPPORT_EMAIL}`, tone: 'info' });
    return false;
  }
}

/** Opens the phone dialer for a safe phone string (e.g. Leta support line or a hired contact). */
export async function callPhone(phone: string | null | undefined): Promise<boolean> {
  const clean = typeof phone === 'string' ? phone.replace(/[^+\d]/g, '') : '';
  if (!clean) {
    showToast({ message: 'No phone number listed', tone: 'warning' });
    return false;
  }
  try {
    await Linking.openURL(`tel:${clean}`);
    return true;
  } catch {
    showToast({ message: `Call ${phone}`, tone: 'info' });
    return false;
  }
}

/** Opens the SMS/Messages app for a safe phone string. */
export async function textPhone(phone: string | null | undefined, body?: string): Promise<boolean> {
  const clean = typeof phone === 'string' ? phone.replace(/[^+\d]/g, '') : '';
  if (!clean) {
    showToast({ message: 'No phone number listed', tone: 'warning' });
    return false;
  }
  const url = body ? `sms:${clean}?body=${encodeURIComponent(body)}` : `sms:${clean}`;
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    showToast({ message: `Text ${phone}`, tone: 'info' });
    return false;
  }
}

/** Opens the mail app for any safe email address (e.g. a hired contact). */
export async function mailTo(email: string | null | undefined, subject?: string, body?: string): Promise<boolean> {
  const clean = typeof email === 'string' ? email.trim() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    showToast({ message: 'No email address listed', tone: 'warning' });
    return false;
  }
  const q = [];
  if (subject) q.push(`subject=${encodeURIComponent(subject)}`);
  if (body) q.push(`body=${encodeURIComponent(body)}`);
  const url = q.length ? `mailto:${clean}?${q.join('&')}` : `mailto:${clean}`;
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    showToast({ message: `Email ${clean}`, tone: 'info' });
    return false;
  }
}

/** Copies text to clipboard and displays a confirmation toast. */
export async function copyToClipboard(value: string, label = 'Copied to clipboard'): Promise<boolean> {
  const text = String(value ?? '');
  if (!text) return false;
  try {
    await Clipboard.setStringAsync(text);
    showToast({ message: label, tone: 'success' });
    return true;
  } catch {
    showToast({ message: 'Could not copy automatically', tone: 'warning' });
    return false;
  }
}
