import { useEffect, useState } from 'react';

import { getJob, useJobsFeed, type Job } from '@/data';

/** Resolves a job from the cached feed or fetches it by ID without triggering synchronous effect renders. */
export function useResolvedJob(jobId: string | undefined): { job: Job | null; loading: boolean } {
  const feed = useJobsFeed();
  const cached = jobId ? (feed.jobs.find((j) => j.id === jobId) ?? null) : null;
  const [remote, setRemote] = useState<{ id: string; job: Job | null } | null>(null);

  useEffect(() => {
    if (!jobId || cached) return;
    let alive = true;
    void getJob(jobId)
      .then((doc) => {
        if (alive) setRemote({ id: jobId, job: doc });
      })
      .catch(() => {
        if (alive) setRemote({ id: jobId, job: null });
      });
    return () => {
      alive = false;
    };
  }, [jobId, cached]);

  if (!jobId) return { job: null, loading: false };
  if (cached) return { job: cached, loading: false };
  if (remote?.id === jobId) return { job: remote.job, loading: false };
  return { job: null, loading: true };
}
