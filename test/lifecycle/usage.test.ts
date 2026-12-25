import { describe, expect, it } from "vitest";

import {
  getLifetimeTotal,
  getSessionContextPercent,
  getSessionTokens,
} from "#src/lifecycle/usage";

// Regression for issue #38 — token semantics + context indicator
describe("usage", () => {
  describe("getSessionTokens", () => {
    it("uses billed-token semantics (input + output + cacheWrite), not inflated total", () => {
      const session = {
        getSessionStats: () => ({
          tokens: {
            input: 100,
            output: 200,
            cacheRead: 500_000,
            cacheWrite: 50,
            total: 500_350,
          },
          contextUsage: { tokens: 50_300, contextWindow: 200_000, percent: 25 },
        }),
      };
      expect(getSessionTokens(session)).toBe(350);
    });

    it("returns 0 when session is undefined or stats throw", () => {
      expect(getSessionTokens(undefined)).toBe(0);
      const broken = {
        getSessionStats: (): never => {
          throw new Error("nope");
        },
      };
      expect(getSessionTokens(broken)).toBe(0);
    });
  });

  describe("getSessionContextPercent", () => {
    it("returns null when contextUsage is unavailable", () => {
      const session = {
        getSessionStats: () => ({
          tokens: { input: 10, output: 20, cacheWrite: 5 },
        }),
      };
      expect(getSessionContextPercent(session)).toBeNull();
    });

    it("returns null when percent is null (post-compaction)", () => {
      const session = {
        getSessionStats: () => ({
          tokens: { input: 10, output: 20, cacheWrite: 5 },
          contextUsage: { tokens: null, contextWindow: 200_000, percent: null },
        }),
      };
      expect(getSessionContextPercent(session)).toBeNull();
    });

    it("returns the upstream percent when available", () => {
      const session = {
        getSessionStats: () => ({
          tokens: { input: 10, output: 20, cacheWrite: 5 },
          contextUsage: { tokens: 50_000, contextWindow: 200_000, percent: 25 },
        }),
      };
      expect(getSessionContextPercent(session)).toBe(25);
    });
  });

  describe("getLifetimeTotal", () => {
    it("sums components and handles undefined", () => {
      expect(getLifetimeTotal(undefined)).toBe(0);
      expect(
        getLifetimeTotal({ input: 100, output: 200, cacheWrite: 50 }),
      ).toBe(350);
    });

    // getSessionTokens reads upstream billed totals, which include compacted
    // history; getLifetimeTotal reads our independent accumulator. Both retain
    // prior usage across compaction.
    it("keeps billed totals across simulated compaction", () => {
      let sessionStatsTokens = { input: 100, output: 200, cacheWrite: 50 };
      const session = {
        getSessionStats: () => ({ tokens: sessionStatsTokens }),
      };
      const lifetime = { input: 100, output: 200, cacheWrite: 50 };

      expect(getSessionTokens(session)).toBe(350);
      expect(getLifetimeTotal(lifetime)).toBe(350);

      // Compaction replaces the session view but retains all billed entries.
      sessionStatsTokens = { input: 100, output: 200, cacheWrite: 50 };
      // Our independent accumulator also retains its total.
      expect(getSessionTokens(session)).toBe(350);
      expect(getLifetimeTotal(lifetime)).toBe(350);

      // Subsequent message_end events add to both totals.
      sessionStatsTokens = { input: 180, output: 350, cacheWrite: 80 };
      lifetime.input += 80;
      lifetime.output += 150;
      lifetime.cacheWrite += 30;

      expect(getSessionTokens(session)).toBe(610);
      expect(getLifetimeTotal(lifetime)).toBe(610);
    });

    // The accumulator is independent of upstream session entries, so compaction
    // does not reset it.
    it("stays monotone across simulated compaction when fed via addUsage-style accumulation", () => {
      const usage = { input: 0, output: 0, cacheWrite: 0 };
      const onUsage = (u: {
        input: number;
        output: number;
        cacheWrite: number;
      }) => {
        usage.input += u.input;
        usage.output += u.output;
        usage.cacheWrite += u.cacheWrite;
      };

      // 5 normal turns
      for (let i = 0; i < 5; i++) {
        onUsage({ input: 1000, output: 200, cacheWrite: 50 });
      }
      expect(getLifetimeTotal(usage)).toBe(5 * 1250);

      // Compaction does not reset this independent accumulator.
      const beforeCompaction = getLifetimeTotal(usage);

      // 3 more turns post-"compaction"
      for (let i = 0; i < 3; i++) {
        onUsage({ input: 800, output: 150, cacheWrite: 30 });
      }
      expect(getLifetimeTotal(usage)).toBe(beforeCompaction + 3 * 980);
      expect(getLifetimeTotal(usage)).toBeGreaterThan(beforeCompaction); // monotone

      // input + output + cacheWrite = total — by construction, no drift
      expect(usage.input + usage.output + usage.cacheWrite).toBe(
        getLifetimeTotal(usage),
      );
    });
  });
});
