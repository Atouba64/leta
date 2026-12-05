/**
 * In-memory token-bucket rate limiter, keyed by "ip:…" / "uid:…".
 *
 * Per-instance only (Cloud Run / ACA may run up to max-instances copies), which is fine as an
 * abuse brake for a low-volume endpoint; a shared store (Redis/Memorystore) would cost money.
 * Memory is bounded: idle buckets are swept and the map is capped.
 */
export function createRateLimiter({ perMinute, burst = perMinute, maxKeys = 10_000, now = Date.now } = {}) {
  const rate = perMinute / 60_000; // tokens per ms
  const buckets = new Map();

  function sweep() {
    const t = now();
    for (const [k, b] of buckets) if (t - b.updated > 10 * 60_000) buckets.delete(k);
    while (buckets.size > maxKeys) buckets.delete(buckets.keys().next().value);
  }
  const timer = setInterval(sweep, 60_000);
  timer.unref?.();

  return {
    /** @returns {{ ok: boolean, retryAfterSec: number, remaining: number }} */
    take(key, cost = 1) {
      const t = now();
      let b = buckets.get(key);
      if (!b) {
        if (buckets.size >= maxKeys) sweep();
        b = { tokens: burst, updated: t };
        buckets.set(key, b);
      }
      b.tokens = Math.min(burst, b.tokens + (t - b.updated) * rate);
      b.updated = t;
      if (b.tokens >= cost) {
        b.tokens -= cost;
        return { ok: true, retryAfterSec: 0, remaining: Math.floor(b.tokens) };
      }
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((cost - b.tokens) / rate / 1000)), remaining: 0 };
    },
    size: () => buckets.size,
    stop: () => clearInterval(timer),
  };
}
