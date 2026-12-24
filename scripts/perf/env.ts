/**
 * Environment for the Lighthouse run (`npm run perf:lighthouse`): a throwaway database, a
 * fixed port and a test-only session secret, kept apart from the end-to-end suite's so the two
 * can run side by side. Every value is a placeholder; nothing here reaches Google or an LLM.
 */
import path from "node:path";

export const PERF_PORT = Number(process.env.PERF_PORT ?? 3200);
export const PERF_BASE_URL = `http://localhost:${PERF_PORT}`;

/** Scratch directory for the database and session cookie. Git-ignored. */
export const PERF_STATE_DIR = path.resolve(__dirname, "../../perf/.state");
export const PERF_DATABASE_FILE = path.join(PERF_STATE_DIR, "perf.db");
export const PERF_COOKIE_FILE = path.join(PERF_STATE_DIR, "session-cookie.txt");

export const PERF_NEXTAUTH_SECRET = "perf-only-secret-not-used-anywhere-else-0123456789";

export const perfServerEnv: Record<string, string> = {
  DATABASE_URL: `file:${PERF_DATABASE_FILE}`,
  NEXTAUTH_URL: PERF_BASE_URL,
  NEXTAUTH_SECRET: PERF_NEXTAUTH_SECRET,
  GOOGLE_CLIENT_ID: "perf-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "perf-client-secret",
  DEMO_MODE: "true",
  LLM_PROVIDER: "",
  LLM_API_KEY: "",
  LLM_MODEL: "",
  LLM_BASE_URL: "",
  NEXT_TELEMETRY_DISABLED: "1",
};
