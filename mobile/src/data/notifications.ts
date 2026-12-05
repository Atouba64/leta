/**
 * In-app inbox helpers. The inbox lives at users/{uid}/notifications (written by the platform; the owner can
 * only flip `read` / `readAt` or delete).
 */
import { useEffect, useState } from 'react';

import { logError } from '@/lib/crash';
import { collection, db, limit, onSnapshot, query, where } from '@/lib/firebase';
import { useSession } from '@/lib/session';

export const UNREAD_LIMIT = 99;

/** Unread inbox items (capped at 99). 0 when signed out or on error. */
export function useUnreadCount(): number {
  const session = useSession();
  const uid = session.status === 'signedIn' ? session.uid : null;
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!uid) {
      setCount(0);
      return;
    }
    const q = query(collection(db, 'users', uid, 'notifications'), where('read', '==', false), limit(UNREAD_LIMIT));
    const unsub = onSnapshot(
      q,
      (snap) => setCount(snap.size),
      (err: unknown) => {
        logError(err, 'notifications.unread');
        setCount(0);
      }
    );
    return () => unsub();
  }, [uid]);

  return uid ? count : 0;
}
