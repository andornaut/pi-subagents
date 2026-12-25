/** usage.ts — Token usage: shapes, accumulator operators, session-stats readers. */

/**
 * Lifetime usage components, accumulated via `message_end` events. This
 * independent accumulator survives compaction. cacheRead is excluded because
 * each turn's cacheRead is the cumulative cached prefix re-read on that one
 * call; summing across turns counts the prefix N times. See issue #38.
 */
export type LifetimeUsage = {
  input: number;
  output: number;
  cacheWrite: number;
};

function sumUsage(usage: LifetimeUsage): number {
  return usage.input + usage.output + usage.cacheWrite;
}

/** Sum of lifetime usage components, or 0 if undefined. */
export function getLifetimeTotal(u?: LifetimeUsage): number {
  return u ? sumUsage(u) : 0;
}

/** Add a usage delta into a target accumulator (mutates target). */
export function addUsage(into: LifetimeUsage, delta: LifetimeUsage): void {
  into.input += delta.input;
  into.output += delta.output;
  into.cacheWrite += delta.cacheWrite;
}

/** Minimal shape we read from upstream `getSessionStats()`. */
export type SessionStatsLike = {
  tokens: { input: number; output: number; cacheWrite: number };
  contextUsage?: { percent: number | null };
};
export type SessionLike = { getSessionStats(): SessionStatsLike };

/**
 * Billed token total: input + output + cacheWrite as reported by upstream
 * `getSessionStats().tokens`. Upstream aggregates all session entries,
 * including history compacted away, so this total does not reset at compaction.
 * `getLifetimeTotal(lifetimeUsage)` reads the independent accumulator fed by
 * `message_end` events.
 *
 * Avoids upstream's `tokens.total` field, which includes `cacheRead`. Each
 * turn's `cacheRead` is the cumulative cached prefix re-read on that call, so
 * summing across turns counts the prefix N times (issue #38).
 */
export function getSessionTokens(session: SessionLike | undefined): number {
  if (!session) {
    return 0;
  }
  try {
    const t = session.getSessionStats().tokens;
    return sumUsage(t);
  } catch {
    return 0;
  }
}

/**
 * Context-window utilization (0–100), or null when unavailable
 * (no model contextWindow, or post-compaction before the next response).
 */
export function getSessionContextPercent(
  session: SessionLike | undefined,
): number | null {
  if (!session) {
    return null;
  }
  try {
    return session.getSessionStats().contextUsage?.percent ?? null;
  } catch {
    return null;
  }
}
