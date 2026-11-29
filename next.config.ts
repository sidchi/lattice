import type { NextConfig } from "next";

/**
 * Baseline security headers for every response. A Content-Security-Policy is deliberately
 * not here yet: Next.js inlines bootstrap scripts, so a useful CSP needs per-request nonces
 * from middleware, which is its own change.
 */
export const securityHeaders = [
  // Lattice is never meant to be framed; this blocks clickjacking on the practice runner.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
] as const;

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: [...securityHeaders] }];
  },
};

export default nextConfig;
