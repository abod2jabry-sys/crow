// حدّ معدل بسيط بالذاكرة — يكفي لأن الموقع سيرفر واحد.
// key = مثلاً "login:IP:email". يرجع true لو مسموح.
const buckets = new Map();

export function rateLimit(key, { max = 10, windowMs = 10 * 60_000 } = {}) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now > b.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  b.count += 1;
  return b.count <= max;
}

// تنظيف كل ٥ دقائق حتى ما تنتفخ الذاكرة.
if (!globalThis.__rlCleanup) {
  globalThis.__rlCleanup = setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets) if (now > b.resetAt) buckets.delete(k);
  }, 5 * 60_000);
  globalThis.__rlCleanup.unref?.();
}

export function clientIp(request) {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown"
  );
}
