import type { NextConfig } from "next";
import { securityHeaders, imageRemotePatterns } from "./src/lib/security/headers.ts";

const nextConfig: NextConfig = {
  // Lets the browser-test run use its own build folder so it never collides with a dev server already running on .next.
  allowedDevOrigins: ["127.0.0.1"],   // dev only: lets the local browser test use 127.0.0.1 without Next blocking its dev resources
  distDir: process.env.NEXT_DIST_DIR || ".next",
  images: {
    // L6: admin-uploaded images are served from the one Supabase project this build is configured for, not from any *.supabase.co project.
    remotePatterns: imageRemotePatterns(process.env),
  },
  // M5: security headers on every route.
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders(process.env) }];
  },
};

export default nextConfig;
