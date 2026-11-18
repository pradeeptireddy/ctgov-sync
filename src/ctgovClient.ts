import { fetchJsonWithRetry, type HttpDependencies, type RetryOptions } from "./httpClient.js";

// Ask only for the fields we store: smaller responses, faster syncs.
export const STUDY_FIELDS = [
  "NCTId",
  "BriefTitle",
  "OverallStatus",
  "StudyType",
  "Phase",
  "Condition",
  "LeadSponsorName",
  "EnrollmentCount",
  "StartDate",
  "LastUpdatePostDate",
] as const;

export type StudyQuery = {
  condition?: string;
  sponsor?: string;
  updatedSince?: string; // YYYY-MM-DD, inclusive
  pageSize?: number;
  maxPages?: number;
};

export type StudyPage = {
  pageNumber: number;
  studies: unknown[]; // raw and untrusted until the mapper validates it
  nextPageToken?: string;
};

type StudiesResponse = { studies?: unknown; nextPageToken?: string };

export function buildStudiesUrl(baseUrl: string, query: StudyQuery, pageToken?: string): string {
  const url = new URL("studies", baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const params = url.searchParams;
  params.set("format", "json");
  params.set("pageSize", String(query.pageSize ?? 100));
  params.set("fields", STUDY_FIELDS.join(","));
  if (query.condition) params.set("query.cond", query.condition);
  if (query.sponsor) params.set("query.spons", query.sponsor);
  // Incremental sync: only studies updated on or after the checkpoint date.
  if (query.updatedSince) params.set("filter.advanced", `AREA[LastUpdatePostDate]RANGE[${query.updatedSince},MAX]`);
  if (pageToken) params.set("pageToken", pageToken);
  return url.toString();
}

export class ClinicalTrialsClient {
  constructor(
    private readonly baseUrl: string,
    private readonly retryOptions: RetryOptions,
    private readonly httpDependencies: HttpDependencies = {},
  ) {}

  // An async generator hands back one page at a time. The caller can save
  // each page before the next one is fetched, so memory use stays flat.
  async *listStudyPages(query: StudyQuery): AsyncGenerator<StudyPage> {
    let pageToken: string | undefined;
    let pageNumber = 0;

    do {
      pageNumber++;
      const url = buildStudiesUrl(this.baseUrl, query, pageToken);
      const body = await fetchJsonWithRetry<StudiesResponse>(url, this.retryOptions, this.httpDependencies);
      if (!body || !Array.isArray(body.studies)) {
        throw new Error(`Unexpected response shape on page ${pageNumber}: missing "studies" array`);
      }
      yield { pageNumber, studies: body.studies, nextPageToken: body.nextPageToken };
      pageToken = body.nextPageToken;
    } while (pageToken && (query.maxPages === undefined || pageNumber < query.maxPages));
  }
}
