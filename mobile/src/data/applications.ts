import { useMemo } from 'react';

import { collection, db, limit, orderBy, query, where } from '@/lib/firebase';
import { useSession } from '@/lib/session';

import { applicationFromSnap } from './converters';
import { useCollection, useDocument, type Loadable } from './hooks';
import type { Application } from './models';

/** Live applications submitted by the signed-in technician. */
export function useTechApplications(): Loadable<Application[]> {
  const session = useSession();
  const uid = session.status === 'signedIn' ? session.uid : null;
  const q = useMemo(
    () => (uid ? query(collection(db, 'applications'), where('techId', '==', uid), orderBy('createdAt', 'desc'), limit(200)) : null),
    [uid]
  );
  return useCollection(q, applicationFromSnap, `techApps:${uid ?? 'none'}`);
}

/** Live applications for jobs owned by the signed-in customer/client. */
export function useClientApplications(jobId?: string | null): Loadable<Application[]> {
  const session = useSession();
  const uid = session.status === 'signedIn' ? session.uid : null;
  const q = useMemo(() => {
    if (!uid) return null;
    if (jobId) {
      return query(collection(db, 'applications'), where('clientId', '==', uid), orderBy('createdAt', 'desc'), limit(200));
    }
    return query(collection(db, 'applications'), where('clientId', '==', uid), orderBy('createdAt', 'desc'), limit(200));
  }, [uid, jobId]);
  const res = useCollection(q, applicationFromSnap, `clientApps:${uid ?? 'none'}`);
  return useMemo(() => {
    if (!jobId) return res;
    return { ...res, data: res.data.filter((a) => a.jobId === jobId) };
  }, [res, jobId]);
}

/** Live single application document by ID. */
export function useApplicationDoc(applicationId: string | null | undefined): Loadable<Application | null> {
  return useDocument(applicationId ? `applications/${applicationId}` : null, applicationFromSnap);
}
