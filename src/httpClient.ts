import { silentLogger, type Logger } from "./logger.js";
import { realClock, type RateLimiter } from "./rateLimiter.js";

export type RetryOptions = {
  maxAttempts: number; // total tries, including the first one
  baseDelayMs: number; // first backoff wait; doubles each retry
  maxDelayMs: number; // ceiling for a single backoff wait
  timeoutMs: number; // give up on one request after this long
};

export type HttpDependencies = {
  fetchImpl?: typeof fetch; // swapped for a fake in tests
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  rateLimiter?: RateLimiter;
  logger?: Logger;
};

// 408 timeout, 429 too many requests, 5xx server trouble: worth retrying.
// 400/401/403/404 mean our request is wrong; retrying won't fix it.
const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_RETRY_AFTER_MS = 60_000;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly bodySnippet: string,
    readonly attempts: number,
  ) {
    super(`HTTP ${status} from ${url} after ${attempts} attempt(s): ${bodySnippet}`);
    this.name = "HttpError";
  }
}

// Exponential backoff with "full jitter": wait a random time between 0 and
// base * 2^(attempt-1). The randomness stops many clients retrying in sync.
export function backoffDelayMs(attempt: number, options: RetryOptions, random: () => number = Math.random): number {
  const ceiling = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** (attempt - 1));
  return Math.round(random() * ceiling);
}

// Retry-After can be seconds ("120") or a date ("Wed, 18 Nov 2026 19:00:00 GMT").
export function parseRetryAfterMs(headerValue: string | null, nowMs: number = Date.now()): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const dateMs = Date.parse(headerValue);
  return Number.isNaN(dateMs) ? undefined : Math.max(0, dateMs - nowMs);
}

export async function fetchJsonWithRetry<T>(
  url: string,
  options: RetryOptions,
  dependencies: HttpDependencies = {},
): Promise<T> {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const sleep = dependencies.sleep ?? realClock.sleep;
  const random = dependencies.random ?? Math.random;
  const logger = dependencies.logger ?? silentLogger;

  for (let attempt = 1; ; attempt++) {
    await dependencies.rateLimiter?.waitForTurn();

    let response: Response;
    try {
      // AbortSignal.timeout cancels the request if it hangs too long.
      response = await fetchImpl(url, {
        signal: AbortSignal.timeout(options.timeoutMs),
        headers: { accept: "application/json", "user-agent": "ctgov-sync/1.0" },
      });
    } catch (networkError) {
      // DNS failure, dropped connection, or our own timeout: all retryable.
      const reason = networkError instanceof Error ? networkError.message : String(networkError);
      if (attempt >= options.maxAttempts) {
        throw new Error(`Network error after ${attempt} attempt(s) for ${url}: ${reason}`, { cause: networkError });
      }
      const delayMs = backoffDelayMs(attempt, options, random);
      logger.warn("network error, retrying", { url, attempt, delayMs, reason });
      await sleep(delayMs);
      continue;
    }

    if (response.ok) return (await response.json()) as T;

    const bodySnippet = (await response.text()).slice(0, 300);
    const retryable = RETRYABLE_STATUS_CODES.has(response.status);
    if (!retryable || attempt >= options.maxAttempts) {
      throw new HttpError(response.status, url, bodySnippet, attempt);
    }

    const serverRequestedDelay = parseRetryAfterMs(response.headers.get("retry-after"));
    const delayMs = Math.min(serverRequestedDelay ?? backoffDelayMs(attempt, options, random), MAX_RETRY_AFTER_MS);
    logger.warn("retryable HTTP status, retrying", { url, status: response.status, attempt, delayMs });
    await sleep(delayMs);
  }
}
