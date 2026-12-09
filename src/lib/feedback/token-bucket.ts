/**
 * Token-bucket arithmetic for the feedback budget (roadmap item 12). Pure functions over a
 * stored `(tokens, refilledAt)` pair, so the policy is unit-testable without a database and
 * the store only has to persist two columns.
 *
 * A bucket holds at most `capacity` tokens and gains `refillPerHour` tokens an hour,
 * continuously. Each evaluation that reaches a model costs one token. A full bucket allows a
 * burst of `capacity` evaluations; after that, requests are paced at the refill rate.
 */

export type BucketPolicy = {
  /** Most tokens the bucket can hold: the largest burst allowed. */
  capacity: number;
  /** Tokens added per hour, accrued continuously. */
  refillPerHour: number;
};

export type BucketState = {
  /** Balance as of `refilledAt`. May be fractional. */
  tokens: number;
  refilledAt: Date;
};

export type TakeResult =
  | { ok: true; state: BucketState }
  | {
      ok: false;
      /** Tokens available now, rounded down, for messages. */
      available: number;
      /** Earliest moment at which `cost` tokens will be available. */
      retryAt: Date;
    };

const MS_PER_HOUR = 3_600_000;

/** Rejects policies that would make the arithmetic meaningless (or a request unsatisfiable). */
export function assertValidPolicy(policy: BucketPolicy): void {
  if (!Number.isFinite(policy.capacity) || policy.capacity < 1) {
    throw new RangeError(`Bucket capacity must be at least 1, got ${policy.capacity}`);
  }
  if (!Number.isFinite(policy.refillPerHour) || policy.refillPerHour <= 0) {
    throw new RangeError(`Bucket refill rate must be positive, got ${policy.refillPerHour}`);
  }
}

/** A brand-new bucket: full, so a user's first session is never throttled. */
export function fullBucket(policy: BucketPolicy, now: Date): BucketState {
  return { tokens: policy.capacity, refilledAt: now };
}

/**
 * The balance at `now`. Elapsed time is clamped at zero, so a clock that steps backwards
 * (or a row written by a server whose clock runs ahead) never drains the bucket.
 */
export function balanceAt(state: BucketState, policy: BucketPolicy, now: Date): number {
  const elapsedMs = Math.max(0, now.getTime() - state.refilledAt.getTime());
  return Math.min(policy.capacity, state.tokens + (elapsedMs / MS_PER_HOUR) * policy.refillPerHour);
}

/**
 * Takes `cost` tokens if they are available at `now`. On success returns the new state to
 * persist; on failure, when to try again. Nothing is consumed by a refused request, so
 * hammering the button does not push `retryAt` further out.
 */
export function take(
  state: BucketState,
  policy: BucketPolicy,
  cost: number,
  now: Date,
): TakeResult {
  if (!Number.isInteger(cost) || cost < 0) {
    throw new RangeError(`Cost must be a non-negative integer, got ${cost}`);
  }
  if (cost > policy.capacity) {
    throw new RangeError(`Cost ${cost} can never fit a bucket of capacity ${policy.capacity}`);
  }
  const balance = balanceAt(state, policy, now);
  if (balance >= cost) {
    return { ok: true, state: { tokens: balance - cost, refilledAt: now } };
  }
  const waitMs = Math.ceil(((cost - balance) / policy.refillPerHour) * MS_PER_HOUR);
  return {
    ok: false,
    available: Math.floor(balance),
    retryAt: new Date(now.getTime() + waitMs),
  };
}

/**
 * Returns `amount` tokens to the bucket at `now`, capped at capacity. Used only to undo a
 * charge for work that never started (see refundFeedbackBudget), never for a failed call.
 */
export function give(
  state: BucketState,
  policy: BucketPolicy,
  amount: number,
  now: Date,
): BucketState {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new RangeError(`Amount must be a non-negative integer, got ${amount}`);
  }
  return {
    tokens: Math.min(policy.capacity, balanceAt(state, policy, now) + amount),
    refilledAt: now,
  };
}
