import { useEffect, useState, type FormEvent } from "react";
import type { StoredTrial } from "../../src/store.js";
import { fetchStudies, type Filters } from "./api.js";

const STATUSES = ["RECRUITING", "NOT_YET_RECRUITING", "ACTIVE_NOT_RECRUITING", "COMPLETED", "TERMINATED", "WITHDRAWN"];
const PHASES = ["EARLY_PHASE1", "PHASE1", "PHASE2", "PHASE3", "PHASE4"];
const EMPTY: Filters = { condition: "", status: "", phase: "" };

// "NOT_YET_RECRUITING" -> "Not yet recruiting", "EARLY_PHASE1" -> "Early phase 1"
const readable = (code: string) => {
  if (code === "NA") return "Not applicable";
  const words = code.toLowerCase().replaceAll("_", " ").replace(/phase(\d)/, "phase $1");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

type Result = { studies: StoredTrial[]; hasMore: boolean };

export function App() {
  const [form, setForm] = useState<Filters>(EMPTY); // what is typed
  const [search, setSearch] = useState({ filters: EMPTY, page: 0 }); // what was submitted
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController(); // cancels an older search that is still loading
    setError("");
    setResult(undefined);
    fetchStudies(search.filters, search.page, controller.signal)
      .then(setResult)
      .catch((problem: Error) => {
        if (!controller.signal.aborted) setError(problem.message);
      });
    return () => controller.abort();
  }, [search]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSearch({ filters: form, page: 0 });
  };

  const select = (name: "status" | "phase", label: string, options: string[]) => (
    <label>
      {label}
      <select value={form[name]} onChange={(event) => setForm({ ...form, [name]: event.target.value })}>
        <option value="">Any</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {readable(option)}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <main>
      <h1>Study search</h1>
      <form onSubmit={submit}>
        <label>
          Condition
          <input
            value={form.condition}
            placeholder="e.g. glioblastoma"
            onChange={(event) => setForm({ ...form, condition: event.target.value })}
          />
        </label>
        {select("status", "Status", STATUSES)}
        {select("phase", "Phase", PHASES)}
        <button type="submit">Search</button>
      </form>

      {error && <p role="alert">{error}</p>}
      {!error && !result && <p>Loading…</p>}
      {result && result.studies.length === 0 && <p>No studies match these filters.</p>}
      {result && result.studies.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Study</th>
              <th>Status</th>
              <th>Phase</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {result.studies.map((study) => (
              <tr key={study.nctId}>
                <td>
                  <a href={study.sourceUrl} target="_blank" rel="noreferrer">
                    {study.briefTitle}
                  </a>
                  <small>{study.nctId}</small>
                </td>
                <td>{readable(study.overallStatus)}</td>
                <td>{study.phases.map(readable).join(", ") || "Not listed"}</td>
                <td>{study.lastUpdatePostDate}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <nav>
        <button disabled={search.page === 0} onClick={() => setSearch({ ...search, page: search.page - 1 })}>
          Previous
        </button>
        <span>Page {search.page + 1}</span>
        <button disabled={!result?.hasMore} onClick={() => setSearch({ ...search, page: search.page + 1 })}>
          Next
        </button>
      </nav>
    </main>
  );
}
