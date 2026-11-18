import type { RetryOptions } from "./httpClient.js";

export type AppConfig = {
  baseUrl: string;
  dbPath: string;
  port: number;
  requestsPerMinute: number;
  retry: RetryOptions;
};

// Settings come from environment variables so the same code runs
// locally, in CI, and in production without edits.
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    baseUrl: env.CTGOV_BASE_URL ?? "https://clinicaltrials.gov/api/v2/",
    dbPath: env.DB_PATH ?? "data/trials.db",
    port: Number(env.PORT ?? 3000),
    // ClinicalTrials.gov asks clients to stay around 50 requests/minute.
    requestsPerMinute: Number(env.REQUESTS_PER_MINUTE ?? 50),
    retry: {
      maxAttempts: Number(env.HTTP_MAX_ATTEMPTS ?? 5),
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      timeoutMs: Number(env.HTTP_TIMEOUT_MS ?? 30_000),
    },
  };
}
