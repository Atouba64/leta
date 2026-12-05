/**
 * External links. Every URL goes through core safeUrl and must be https (Custom Tabs / SFSafariViewController,
 * never a WebView). mailto: is allowed only to SUPPORT_EMAIL.
 */
import { safeUrl } from '@leta/core';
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
