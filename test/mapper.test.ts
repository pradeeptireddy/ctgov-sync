import { describe, expect, it } from "vitest";
import { contentHash, mapStudy } from "../src/mapper.js";
import { loadFixture } from "./helpers.js";

const [firstStudy] = loadFixture("studies-page-1.json").studies;
const studyWithoutPhase = loadFixture("studies-page-2.json").studies.find(
  (study) => !study.protocolSection.designModule?.phases,
);

describe("mapStudy", () => {
  it("flattens a real ClinicalTrials.gov study into a TrialRecord", () => {
    const result = mapStudy(firstStudy);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record).toMatchObject({
      nctId: "NCT07708961",
      overallStatus: "RECRUITING",
      phases: ["PHASE2"],
      leadSponsor: "Mayo Clinic",
      lastUpdatePostDate: "2026-10-26",
      sourceUrl: "https://clinicaltrials.gov/study/NCT07708961",
    });
  });

  it("defaults optional fields instead of failing (e.g. observational studies have no phase)", () => {
    const result = mapStudy(studyWithoutPhase);
    expect(result.ok && result.record.phases).toEqual([]);
  });

  it("rejects a malformed NCT ID but keeps the ID for the dead-letter record", () => {
    const broken = structuredClone(firstStudy);
    broken.protocolSection.identificationModule.nctId = "NCT123";
    const result = mapStudy(broken);
    expect(result).toMatchObject({ ok: false, nctId: "NCT123" });
    expect(!result.ok && result.error).toMatch(/nctId/);
  });

  it("rejects a study with no last-update date (we need it for checkpoints)", () => {
    const broken = structuredClone(firstStudy);
    delete broken.protocolSection.statusModule.lastUpdatePostDateStruct;
    expect(mapStudy(broken).ok).toBe(false);
  });

  it("ignores fields it doesn't know about", () => {
    const extended = structuredClone(firstStudy);
    extended.protocolSection.brandNewModule = { surprise: true };
    expect(mapStudy(extended).ok).toBe(true);
  });
});

describe("contentHash", () => {
  it("is stable for the same content and changes when content changes", () => {
    const result = mapStudy(firstStudy);
    if (!result.ok) throw new Error("fixture should map");
    const sameAgain = mapStudy(structuredClone(firstStudy));
    if (!sameAgain.ok) throw new Error("fixture should map");

    expect(contentHash(result.record)).toBe(contentHash(sameAgain.record));
    expect(contentHash({ ...result.record, overallStatus: "COMPLETED" })).not.toBe(contentHash(result.record));
  });
});
