import { describe, expect, it } from "vitest";
import { RateLimiter } from "../src/rateLimiter.js";

describe("RateLimiter", () => {
  it("spaces back-to-back calls evenly (60/min = one per second)", async () => {
    const waits: number[] = [];
    const limiter = new RateLimiter(60, { now: () => 0, sleep: async (ms) => void waits.push(ms) });

    await Promise.all([limiter.waitForTurn(), limiter.waitForTurn(), limiter.waitForTurn()]);

    expect(waits).toEqual([1_000, 2_000]); // first call goes immediately
  });

  it("does not wait when calls are already far enough apart", async () => {
    let time = 0;
    const waits: number[] = [];
    const limiter = new RateLimiter(60, { now: () => time, sleep: async (ms) => void waits.push(ms) });

    await limiter.waitForTurn();
    time = 5_000;
    await limiter.waitForTurn();

    expect(waits).toEqual([]);
  });
});
