import type { StoredTrial } from "../../src/store.js";

export const PAGE_SIZE = 25;
export type Filters = { condition: string; status: string; phase: string };

// Turn the form values into the query string that GET /trials understands.
// We ask for one extra row so we know whether a "Next" page exists.
export function trialsUrl(filters: Filters, page: number): string {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE + 1), offset: String(page * PAGE_SIZE) });
  for (const [name, value] of Object.entries(filters)) {
    if (value.trim()) params.set(name, value.trim());
  }
  return `/trials?${params}`;
}

export async function fetchStudies(filters: Filters, page: number, signal?: AbortSignal) {
  const response = await fetch(trialsUrl(filters, page), { signal });
  if (!response.ok) throw new Error(`Search failed (HTTP ${response.status})`);
  const { trials } = (await response.json()) as { trials: StoredTrial[] };
  return { studies: trials.slice(0, PAGE_SIZE), hasMore: trials.length > PAGE_SIZE };
}
