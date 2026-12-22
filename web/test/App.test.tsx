// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";

const study = {
  nctId: "NCT07708961",
  briefTitle: "Example study",
  overallStatus: "RECRUITING",
  phases: ["PHASE2"],
  lastUpdatePostDate: "2026-11-18",
  sourceUrl: "https://clinicaltrials.gov/study/NCT07708961",
};

const fakeApi = (trials: unknown[], status = 200) => {
  const fetchImpl = vi.fn(async (_url: string) => new Response(JSON.stringify({ trials }), { status }));
  vi.stubGlobal("fetch", fetchImpl);
  return fetchImpl;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("study search screen", () => {
  it("lists studies returned by the API", async () => {
    fakeApi([study]);
    render(<App />);
    expect(await screen.findByText("Example study")).toBeTruthy();
  });

  it("sends the chosen filters to the API", async () => {
    const fetchImpl = fakeApi([]);
    render(<App />);
    fireEvent.change(screen.getByLabelText("Condition"), { target: { value: "glioblastoma" } });
    fireEvent.change(screen.getByLabelText("Phase"), { target: { value: "PHASE2" } });
    fireEvent.click(screen.getByText("Search"));
    await screen.findByText("No studies match these filters.");
    expect(fetchImpl.mock.lastCall?.[0]).toBe("/trials?limit=26&offset=0&condition=glioblastoma&phase=PHASE2");
  });

  it("shows an error when the API fails", async () => {
    fakeApi([], 500);
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toContain("HTTP 500");
  });
});
