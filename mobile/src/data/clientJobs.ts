import { useMemo } from 'react';

import { collection, db, limit, query, where } from '@/lib/firebase';
import { useSession } from '@/lib/session';

import { jobFromSnap } from './converters';
import { useCollection, useDocument, type Loadable } from './hooks';
import type { Job } from './models';

/** Live jobs owned by the signed-in customer/client (all statuses: draft, pending_review, open, closed, rejected). */
export function useClientJobs(): Loadable<Job[]> {
  const session = useSession();
  const uid = session.status === 'signedIn' ? session.uid : null;
  const q = useMemo(() => (uid ? query(collection(db, 'jobs'), where('clientId', '==', uid), limit(200)) : null), [uid]);
  const res = useCollection(q, jobFromSnap, `clientJobs:${uid ?? 'none'}`);
  return useMemo(() => {
    const sorted = [...res.data].sort((a, b) => {
      const am = Date.parse(a.updatedAt ?? a.createdAt ?? a.postedAt ?? '') || 0;
      const bm = Date.parse(b.updatedAt ?? b.createdAt ?? b.postedAt ?? '') || 0;
      return bm - am;
    });
    return { ...res, data: sorted };
  }, [res]);
}

export function useClientJobDoc(jobId: string | null | undefined): Loadable<Job | null> {
  return useDocument(jobId && jobId !== 'new' ? `jobs/${jobId}` : null, jobFromSnap);
}
