/**
 * Maps every incoming URL (App Links, leta:// / leta-dev://, notification routes) to an allow-listed app
 * path. Anything unknown or invalid becomes '/'. Opening a link never performs a mutation.
 */
import { mapIncomingUrl } from '@/lib/deeplinks';

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    return mapIncomingUrl(path);
  } catch {
    return '/';
  }
}
