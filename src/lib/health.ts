import packageJson from "../../package.json";

import { getServerEnv } from "./env";

export type HealthReport = {
  status: "ok";
  service: "lattice";
  version: string;
  environment: string;
  timestamp: string;
};

/** Builds the payload served by GET /api/health. `now` is injectable for tests. */
export function buildHealthReport(now: Date = new Date()): HealthReport {
  return {
    status: "ok",
    service: "lattice",
    // From package.json at build time: `next start` on Vercel runs without npm, so
    // npm_package_version would be unset there.
    version: packageJson.version,
    environment: getServerEnv().NODE_ENV,
    timestamp: now.toISOString(),
  };
}
