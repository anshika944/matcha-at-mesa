/**
 * M7: app-level brake on password guessing. Pure and injectable so it can be unit tested.
 * Limits: 5 failed attempts per email and 20 per client address inside a 15 minute window; after that the key is locked until the
 * window passes. A success clears that email's count. State is per server instance (memory), so on serverless hosting it is a
 * second line behind Supabase Auth's own rate limits, which are the primary control and must be checked on the staging project.
 */
export type ThrottleOptions = { windowMs?: number; maxPerEmail?: number; maxPerClient?: number; now?: () => number; maxKeys?: number };
type Entry = { count: number; first: number };

export function createLoginThrottle(opts: ThrottleOptions = {}) {
  const windowMs = opts.windowMs ?? 15 * 60_000, maxEmail = opts.maxPerEmail ?? 5, maxClient = opts.maxPerClient ?? 20;
  const now = opts.now ?? Date.now, maxKeys = opts.maxKeys ?? 5000;
  const emails = new Map<string, Entry>(), clients = new Map<string, Entry>();

  const live = (m: Map<string, Entry>, k: string): Entry | undefined => {
    const e = m.get(k);
    if (e && now() - e.first >= windowMs) { m.delete(k); return undefined; }
    return e;
  };
  const bump = (m: Map<string, Entry>, k: string) => {
    const e = live(m, k);
    if (e) e.count++;
    else {
      if (m.size >= maxKeys) m.delete(m.keys().next().value as string);   // bounded memory: drop the oldest key
      m.set(k, { count: 1, first: now() });
    }
  };
  const norm = (s: string) => s.trim().toLowerCase().slice(0, 254);

  return {
    /** Call BEFORE checking the password. */
    check(email: string, client: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
      const a = live(emails, norm(email)), b = live(clients, client);
      const locked = [a && a.count >= maxEmail ? a : null, b && b.count >= maxClient ? b : null].filter(Boolean) as Entry[];
      if (locked.length === 0) return { allowed: true };
      const until = Math.max(...locked.map((e) => e.first + windowMs));
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((until - now()) / 1000)) };
    },
    failure(email: string, client: string) { bump(emails, norm(email)); bump(clients, client); },
    success(email: string) { emails.delete(norm(email)); },
    size: () => ({ emails: emails.size, clients: clients.size }),
  };
}

export const loginThrottle = createLoginThrottle();

/** Best-effort client address from proxy headers. Only used as a throttle key, never for authorisation. */
export function clientKey(h: { get(name: string): string | null }): string {
  const fwd = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim();
  return (fwd || "unknown").slice(0, 64);
}
