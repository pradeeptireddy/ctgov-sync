import { createHash } from "node:crypto";
import { z } from "zod";

// ClinicalTrials.gov dates can be partial: "2026-08" or "2026-08-28".
const partialDate = z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/, "expected YYYY-MM or YYYY-MM-DD");

// The contract we expect from the API. zod checks each field at runtime;
// unknown extra fields are dropped, so new API fields won't break us.
const rawStudySchema = z.object({
  protocolSection: z.object({
    identificationModule: z.object({
      nctId: z.string().regex(/^NCT\d{8}$/, "expected NCT followed by 8 digits"),
      briefTitle: z.string().min(1),
    }),
    statusModule: z.object({
      overallStatus: z.string().min(1),
      startDateStruct: z.object({ date: partialDate }).optional(),
      lastUpdatePostDateStruct: z.object({ date: partialDate }),
    }),
    sponsorCollaboratorsModule: z.object({ leadSponsor: z.object({ name: z.string() }) }).optional(),
    conditionsModule: z.object({ conditions: z.array(z.string()) }).optional(),
    designModule: z
      .object({
        studyType: z.string().optional(),
        phases: z.array(z.string()).optional(),
        enrollmentInfo: z.object({ count: z.number().int().nonnegative() }).optional(),
      })
      .optional(),
  }),
});

// Our own clean shape: flat, predictable, and independent of the API's nesting.
export type TrialRecord = {
  nctId: string;
  briefTitle: string;
  overallStatus: string;
  studyType: string | null;
  phases: string[];
  conditions: string[];
  leadSponsor: string | null;
  enrollmentCount: number | null;
  startDate: string | null;
  lastUpdatePostDate: string;
  sourceUrl: string;
};

export type MapResult =
  | { ok: true; record: TrialRecord }
  | { ok: false; nctId: string | null; error: string };

export function mapStudy(rawStudy: unknown): MapResult {
  const parsed = rawStudySchema.safeParse(rawStudy);
  if (!parsed.success) {
    const error = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    return { ok: false, nctId: findNctId(rawStudy), error };
  }

  const { identificationModule, statusModule, sponsorCollaboratorsModule, conditionsModule, designModule } =
    parsed.data.protocolSection;

  return {
    ok: true,
    record: {
      nctId: identificationModule.nctId,
      briefTitle: identificationModule.briefTitle.trim(),
      overallStatus: statusModule.overallStatus,
      studyType: designModule?.studyType ?? null,
      phases: designModule?.phases ?? [],
      conditions: conditionsModule?.conditions ?? [],
      leadSponsor: sponsorCollaboratorsModule?.leadSponsor.name ?? null,
      enrollmentCount: designModule?.enrollmentInfo?.count ?? null,
      startDate: statusModule.startDateStruct?.date ?? null,
      lastUpdatePostDate: statusModule.lastUpdatePostDateStruct.date,
      sourceUrl: `https://clinicaltrials.gov/study/${identificationModule.nctId}`,
    },
  };
}

// A fingerprint of the record's content. Same content -> same hash, so we can
// tell "really changed" from "re-sent but identical" without comparing fields.
export function contentHash(record: TrialRecord): string {
  return createHash("sha256").update(JSON.stringify(record)).digest("hex");
}

// Best effort: keep the ID on rejected records so someone can look them up.
function findNctId(rawStudy: unknown): string | null {
  const nctId = (rawStudy as { protocolSection?: { identificationModule?: { nctId?: unknown } } })?.protocolSection
    ?.identificationModule?.nctId;
  return typeof nctId === "string" ? nctId : null;
}
