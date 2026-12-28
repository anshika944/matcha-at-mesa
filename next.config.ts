import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets the browser-test run use its own build folder so it never collides with a dev server already running on .next.
  allowedDevOrigins: ["127.0.0.1"],   // dev only: lets the local browser test use 127.0.0.1 without Next blocking its dev resources
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },     // the admin pages cannot be framed by another site
    ] }];
  },
  images: {
    // Admin-uploaded images will be served from Supabase Storage.
    remotePatterns: [
      { protocol: "https", hostname: "**.supabase.co", pathname: "/storage/v1/object/public/**" },
      // Only when the app is pointed at the local browser-test backend (never in a real deployment).
      ...(process.env.NEXT_PUBLIC_SUPABASE_URL?.startsWith("http://127.0.0.1:") ? [{ protocol: "http" as const, hostname: "127.0.0.1", port: "54399", pathname: "/storage/v1/object/public/**" }] : []),
    ],
  },
};

export default nextConfig;
