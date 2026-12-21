import { z } from "zod";

import { parseAdminEmails } from "./admin/roles";
import type { BucketPolicy } from "./feedback/token-bucket";
import { MAX_QUESTIONS } from "./practice/limits";

import {
  DEFAULT_DATABASE_URL,
  type DatabaseProvider,
  databaseProvider,
  UnsupportedDatabaseUrlError,
} from "./db-provider";

/**
 * Server-side environment schema.
 *
 * Everything is optional so a fresh clone builds and runs with zero configuration: the
 * database defaults to a local SQLite file and sign-in stays off until Google OAuth or demo
 * mode is configured. Cross-field rules (see {@link parseServerEnv}) reject half-configured
 * setups.
 */
const flag = z
  .enum(["true", "false", "1", "0"], { message: 'must be "true" or "false"' })
  .transform((value) => value === "true" || value === "1");

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** `file:<path>` (SQLite) or `postgres://…`. The app's runtime connection; may be pooled. */
  DATABASE_URL: z.string().min(1).optional(),
  /** Unpooled Postgres URL for the Prisma CLI (migrations). Read by prisma.config.ts. */
  DIRECT_URL: z.string().min(1).optional(),
  NEXTAUTH_URL: z.string().url().optional(),
  NEXTAUTH_SECRET: z.string().min(32, "NEXTAUTH_SECRET must be at least 32 characters").optional(),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  /** Lets visitors try the app with a throwaway account, no Google sign-in (roadmap item 9). */
  DEMO_MODE: flag.optional(),
  /** Bearer token Vercel Cron sends to /api/cron/*. Unset means those endpoints refuse. */
  CRON_SECRET: z.string().min(16, "CRON_SECRET must be at least 16 characters").optional(),
  /**
   * Comma- or space-separated emails promoted to admin when they sign in (roadmap item 17).
   * Bootstrap only: it never demotes; see src/lib/admin/roles.ts.
   */
  ADMIN_EMAILS: z.string().optional(),
  /** Set by Vercel on its build and runtime machines. */
  VERCEL: z.string().optional(),
  /** Answer feedback (roadmap item 6). Unset means the offline heuristic evaluator. */
  LLM_PROVIDER: z.enum(["anthropic", "openai", "heuristic"]).optional(),
  LLM_API_KEY: z.string().min(1).optional(),
  LLM_MODEL: z.string().min(1).optional(),
  /** Overrides the provider's API base URL (gateways, OpenAI-compatible servers). */
  LLM_BASE_URL: z.string().url().optional(),
  /**
   * Per-user feedback budget (roadmap item 12): the burst size, in answer evaluations. At
   * least a full session, or a session could never get feedback in one request.
   */
  FEEDBACK_BUDGET_CAPACITY: z.coerce
    .number()
    .int()
    .min(MAX_QUESTIONS, `must be at least ${MAX_QUESTIONS}, the most answers in one session`)
    .max(1_000)
    .optional(),
  /** Answer evaluations the budget regains per hour. */
  FEEDBACK_BUDGET_REFILL_PER_HOUR: z.coerce.number().positive().max(100_000).optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export class EnvValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid environment configuration:\n  - ${issues.join("\n  - ")}`);
    this.name = "EnvValidationError";
  }
}

/** Empty strings in .env files mean "unset", not "set to empty". */
function dropEmpty(source: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => Boolean(entry[1])),
  );
}

/**
 * Parses and validates an environment record. Pure, so it is trivially testable;
 * callers normally use {@link getServerEnv}.
 */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const result = serverEnvSchema.safeParse(dropEmpty(source));
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }

  const env = result.data;
  const issues: string[] = [];
  issues.push(...databaseIssues(env));
  const googlePair = [env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET];
  if (googlePair.some(Boolean) && !googlePair.every(Boolean)) {
    issues.push("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together");
  }
  // Session JWTs are encrypted with NEXTAUTH_SECRET, and middleware must be able to read
  // them. A per-process fallback secret would silently log everyone out on every restart,
  // so turning sign-in on without one is a configuration error.
  if (googlePair.every(Boolean) && !env.NEXTAUTH_SECRET) {
    issues.push("NEXTAUTH_SECRET is required when Google sign-in is configured");
  }
  if (env.DEMO_MODE && !env.NEXTAUTH_SECRET) {
    issues.push("NEXTAUTH_SECRET is required when DEMO_MODE is on");
  }
  for (const email of parseAdminEmails(env.ADMIN_EMAILS)) {
    if (!z.string().email().safeParse(email).success) {
      issues.push(`ADMIN_EMAILS: "${email}" is not an email address`);
    }
  }
  const remoteLlm = env.LLM_PROVIDER === "anthropic" || env.LLM_PROVIDER === "openai";
  if (remoteLlm && (!env.LLM_API_KEY || !env.LLM_MODEL)) {
    issues.push(
      `LLM_API_KEY and LLM_MODEL are required when LLM_PROVIDER is "${env.LLM_PROVIDER}"`,
    );
  }
  // A key with no provider is almost certainly a typo'd provider name; failing loudly beats
  // silently grading with the heuristic while the operator believes an LLM is in use.
  if (!remoteLlm && (env.LLM_API_KEY || env.LLM_MODEL || env.LLM_BASE_URL)) {
    issues.push(
      'LLM_API_KEY, LLM_MODEL and LLM_BASE_URL need LLM_PROVIDER "anthropic" or "openai"',
    );
  }
  if (issues.length > 0) throw new EnvValidationError(issues);
  return env;
}

function databaseIssues(env: z.infer<typeof serverEnvSchema>): string[] {
  const issues: string[] = [];
  const providerOf = (name: string, url: string): DatabaseProvider | undefined => {
    try {
      return databaseProvider(url);
    } catch (error) {
      if (!(error instanceof UnsupportedDatabaseUrlError)) throw error;
      issues.push(`${name}: ${error.message}`);
      return undefined;
    }
  };

  const provider = providerOf("DATABASE_URL", env.DATABASE_URL ?? DEFAULT_DATABASE_URL);
  if (env.DIRECT_URL) {
    const direct = providerOf("DIRECT_URL", env.DIRECT_URL);
    if (direct && (direct !== "postgresql" || provider !== "postgresql")) {
      issues.push("DIRECT_URL is for Postgres: set it only alongside a postgres:// DATABASE_URL");
    }
  }
  // Vercel functions have a read-only, per-instance filesystem: a SQLite file there either
  // fails to open or silently forgets every write when the instance is recycled.
  if (env.VERCEL && provider === "sqlite") {
    issues.push("DATABASE_URL must be a Postgres URL on Vercel; SQLite files do not persist there");
  }
  return issues;
}

/** Sign-in settings, present only when at least one sign-in method is configured. */
export type AuthConfig = {
  /** Encrypts session cookies. */
  secret: string;
  /** Google OAuth client, or `null` when only demo mode is on. */
  google: { clientId: string; clientSecret: string } | null;
  /** Demo mode: visitors can start a throwaway account without signing in. */
  demo: boolean;
};

/**
 * Sign-in is optional so the app runs on a fresh clone. Returns `null` when neither Google
 * OAuth nor demo mode is configured; {@link parseServerEnv} has already rejected
 * half-configured setups.
 */
export function getAuthConfig(env: ServerEnv): AuthConfig | null {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, NEXTAUTH_SECRET, DEMO_MODE } = env;
  if (!NEXTAUTH_SECRET) return null;
  const google =
    GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET
      ? { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET }
      : null;
  const demo = DEMO_MODE === true;
  if (!google && !demo) return null;
  return { secret: NEXTAUTH_SECRET, google, demo };
}

/** LLM settings for answer feedback; `null` means the offline heuristic evaluator. */
export type LlmConfig = {
  provider: "anthropic" | "openai";
  apiKey: string;
  model: string;
  baseUrl?: string;
};

export function getLlmConfig(env: ServerEnv): LlmConfig | null {
  const { LLM_PROVIDER, LLM_API_KEY, LLM_MODEL, LLM_BASE_URL } = env;
  if ((LLM_PROVIDER !== "anthropic" && LLM_PROVIDER !== "openai") || !LLM_API_KEY || !LLM_MODEL) {
    return null;
  }
  return {
    provider: LLM_PROVIDER,
    apiKey: LLM_API_KEY,
    model: LLM_MODEL,
    ...(LLM_BASE_URL && { baseUrl: LLM_BASE_URL }),
  };
}

/**
 * Defaults for the feedback budget: a burst of three full sessions, then one evaluation every
 * three minutes. Generous for someone practicing, tight enough that a scripted loop against a
 * paid model costs at most 20 calls an hour per account.
 */
export const DEFAULT_FEEDBACK_BUDGET: BucketPolicy = { capacity: 9, refillPerHour: 20 };

export function getFeedbackBudgetPolicy(env: ServerEnv): BucketPolicy {
  return {
    capacity: env.FEEDBACK_BUDGET_CAPACITY ?? DEFAULT_FEEDBACK_BUDGET.capacity,
    refillPerHour: env.FEEDBACK_BUDGET_REFILL_PER_HOUR ?? DEFAULT_FEEDBACK_BUDGET.refillPerHour,
  };
}

let cached: ServerEnv | undefined;

/** Validated server environment, parsed once per process. */
export function getServerEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}
