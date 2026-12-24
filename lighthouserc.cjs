/* eslint-disable @typescript-eslint/no-require-imports -- Lighthouse CI loads this file as CommonJS. */
/**
 * Lighthouse CI configuration (roadmap item 19). Run it with `npm run perf:lighthouse`
 * after a production build; docs/performance.md explains what is measured and why.
 *
 * Pages are measured with Lighthouse's default mobile profile (simulated slow 4G, 4x CPU
 * slowdown), the harder of the two, and each is loaded three times with the median asserted
 * so one noisy run does not fail the build. Signed-in pages are measured with the session
 * cookie that scripts/perf/fixture.ts writes; without it they would just redirect to /signin.
 */
const { readFileSync } = require("node:fs");

const PORT = process.env.PERF_PORT || "3200";
const origin = `http://localhost:${PORT}`;

function sessionCookie() {
  try {
    return readFileSync(
      process.env.PERF_COOKIE_FILE || "perf/.state/session-cookie.txt",
      "utf8",
    ).trim();
  } catch {
    return undefined;
  }
}

const cookie = sessionCookie();

/** Page-load metrics, in the units Lighthouse reports them (milliseconds, unitless for CLS). */
const metrics = {
  "first-contentful-paint": ["error", { maxNumericValue: 1800, aggregationMethod: "median" }],
  "largest-contentful-paint": ["error", { maxNumericValue: 2500, aggregationMethod: "median" }],
  "total-blocking-time": ["error", { maxNumericValue: 250, aggregationMethod: "median" }],
  "cumulative-layout-shift": ["error", { maxNumericValue: 0.1, aggregationMethod: "median" }],
};

module.exports = {
  ci: {
    collect: {
      url: [
        `${origin}/`,
        `${origin}/questions`,
        `${origin}/questions/design-rate-limiter`,
        `${origin}/signin`,
        `${origin}/dashboard`,
        `${origin}/history`,
      ],
      numberOfRuns: 3,
      startServerCommand: `npx next start --port ${PORT}`,
      startServerReadyPattern: "Ready in",
      startServerReadyTimeout: 60000,
      settings: {
        // CI containers have no user namespace sandbox; the pages are our own.
        chromeFlags: "--no-sandbox --headless=new",
        ...(cookie ? { extraHeaders: { Cookie: cookie } } : {}),
      },
    },
    assert: {
      assertions: {
        "categories:performance": ["error", { minScore: 0.9, aggregationMethod: "median-run" }],
        "categories:accessibility": ["error", { minScore: 0.95, aggregationMethod: "median-run" }],
        "categories:best-practices": ["error", { minScore: 0.9, aggregationMethod: "median-run" }],
        ...metrics,
      },
    },
    upload: { target: "filesystem", outputDir: "perf/.lighthouse" },
  },
};
