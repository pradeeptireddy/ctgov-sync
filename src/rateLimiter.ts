// Spaces requests evenly so we never exceed N requests per minute.
// Each caller "books" the next free time slot, so even concurrent
// callers line up in order instead of all firing at once.

export type Clock = {
  now: () => number;
  sleep: (milliseconds: number) => Promise<void>;
};

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

export class RateLimiter {
  private readonly intervalMs: number;
  private nextFreeSlotAt = 0;

  constructor(requestsPerMinute: number, private readonly clock: Clock = realClock) {
    if (requestsPerMinute <= 0) throw new Error("requestsPerMinute must be positive");
    this.intervalMs = 60_000 / requestsPerMinute;
  }

  async waitForTurn(): Promise<void> {
    const now = this.clock.now();
    const mySlotAt = Math.max(now, this.nextFreeSlotAt);
    this.nextFreeSlotAt = mySlotAt + this.intervalMs;
    const waitMs = mySlotAt - now;
    if (waitMs > 0) await this.clock.sleep(waitMs);
  }
}
