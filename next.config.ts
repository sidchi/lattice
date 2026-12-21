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
  // The admin question import posts a JSON file of up to 1 MB, and its apply step posts it
  // again (src/lib/questions/transfer.ts); the 1 MB default would reject the second.
  experimental: { serverActions: { bodySizeLimit: "3mb" } },
  async headers() {
    return [{ source: "/:path*", headers: [...securityHeaders] }];
  },
};

export default nextConfig;
