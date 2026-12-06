/**
 * In-app inbox helpers. The inbox lives at users/{uid}/notifications (written by the platform; the owner can
 * only flip `read` / `readAt` or delete).
 */
import { useEffect, useMemo, useState } from 'react';

import { logError } from '@/lib/crash';
import {
  collection,
  db,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from '@/lib/firebase';
import { useSession } from '@/lib/session';

import { notificationFromSnap } from './converters';
import { useCollection, type Loadable } from './hooks';
import type { AppNotification } from './models';

export const UNREAD_LIMIT = 99;

/** Live list of inbox notifications (newest first). */
export function useNotificationsList(): Loadable<AppNotification[]> {
  const session = useSession();
  const uid = session.status === 'signedIn' ? session.uid : null;
  const q = useMemo(
    () => (uid ? query(collection(db, 'users', uid, 'notifications'), orderBy('createdAt', 'desc'), limit(100)) : null),
    [uid]
  );
  return useCollection(q, notificationFromSnap, `notifs:${uid ?? 'none'}`);
}

export async function markNotificationRead(uid: string, notificationId: string, read = true): Promise<void> {
  await updateDoc(doc(db, 'users', uid, 'notifications', notificationId), {
    read,
    readAt: read ? serverTimestamp() : null,
  });
}

export async function markAllNotificationsRead(uid: string, notifications: AppNotification[]): Promise<void> {
  const unread = notifications.filter((n) => !n.read);
  if (!unread.length) return;
  const batch = writeBatch(db);
  for (const n of unread) {
    batch.update(doc(db, 'users', uid, 'notifications', n.id), { read: true, readAt: serverTimestamp() });
  }
  await batch.commit();
}

export async function deleteNotificationItem(uid: string, notificationId: string): Promise<void> {
  await deleteDoc(doc(db, 'users', uid, 'notifications', notificationId));
}

/** Unread inbox items (capped at 99). 0 when signed out or on error. */
export function useUnreadCount(): number {
  const session = useSession();
  const uid = session.status === 'signedIn' ? session.uid : null;
  const [state, setState] = useState<{ uid: string; count: number } | null>(null);

  useEffect(() => {
    if (!uid) return;
    const q = query(collection(db, 'users', uid, 'notifications'), where('read', '==', false), limit(UNREAD_LIMIT));
    const unsub = onSnapshot(
      q,
      (snap) => setState({ uid, count: snap.size }),
      (err: unknown) => {
        logError(err, 'notifications.unread');
        setState({ uid, count: 0 });
      }
    );
    return () => unsub();
  }, [uid]);

  return uid && state?.uid === uid ? state.count : 0;
}
