/** Central place for Supabase env access. Never log these values. */
export function supabaseUrl() {
  const v = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!v) throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set");
  return v.replace(/\/$/, "");
}
export function publishableKey() {
  const v = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!v) throw new Error("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not set");
  return v;
}
export const isSupabaseConfigured = () => Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);

export const MEDIA_BUCKET = "newsletter-media";

/** Storage path → URL. Local (/assets/…) and absolute URLs pass through untouched. */
export function mediaUrl(path: string) {
  if (path.startsWith("/") || /^https?:\/\//.test(path)) return path;
  return `${supabaseUrl()}/storage/v1/object/public/${MEDIA_BUCKET}/${path}`;
}
