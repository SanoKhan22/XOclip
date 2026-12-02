"use client";

import { createClient } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { browserAuthConfig } from "./browser-auth-config";
import { processingTime } from "./hosted-session";
import { request } from "./staging-client";

type Admission = { paused: boolean };
type RecordedQueue = {
  queued: number;
  running: number;
  oldest_queued_seconds: number | null;
  failures: { job_id: string; attempt_id: string | null; stage: string; category: string | null }[];
};
const failureCategories: Record<string, string> = {
  source: "Source preparation", render: "Rendering", delivery: "Clip delivery", worker_timeout: "Worker timeout",
};
type Job = {
  id: string;
  status: string;
  stage: string;
  progress: number;
  attempts: { id: string; attempt_no: number; status: string; lease_expires_at: string | null }[];
};
const errorText = (error: unknown) => error instanceof Error ? error.message : "The request failed.";
const jobPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function HostedOps() {
  const [token, setToken] = useState<string>();
  const [authError, setAuthError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let unsubscribe: (() => void) | undefined;
    browserAuthConfig(controller.signal).then((config) => {
      if (controller.signal.aborted) return;
      const auth = createClient(config.url, config.publishable_key, {
        auth: { flowType: "pkce", storage: window.sessionStorage },
      });
      const { data } = auth.auth.onAuthStateChange((_event, session) => setToken(session?.access_token ?? ""));
      unsubscribe = () => data.subscription.unsubscribe();
    }).catch((failure) => {
      if (!controller.signal.aborted) setAuthError(errorText(failure));
    });
    return () => { controller.abort(); unsubscribe?.(); };
  }, []);

  return (
    <main className="mx-auto max-w-2xl space-y-6 px-5 py-12">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold">Operations</h1>
        <a className="underline" href="/">Back to dashboard</a>
      </header>
      {token === "" && <p><a className="underline" href="/staging/">Sign in</a> in this tab, then return here.</p>}
      {authError && <p role="alert">{authError}</p>}
      {token && <OperatorControls key={token} token={token} />}
    </main>
  );
}

function OperatorControls({ token }: { token: string }) {
  const [admission, setAdmission] = useState<Admission>();
  const [admissionError, setAdmissionError] = useState("");
  const [lookupError, setLookupError] = useState("");
  const [jobId, setJobId] = useState("");
  const [job, setJob] = useState<Job>();
  const [changing, setChanging] = useState(false);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    request<Admission>("/v1/ops/admission", token, { signal: controller.signal })
      .then((state) => {
        if (!controller.signal.aborted) {
          setAdmission(state);
          setAdmissionError("");
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted) {
          setAdmission(undefined);
          setAdmissionError(errorText(failure));
        }
      });
    return () => controller.abort();
  }, [token]);

  async function changeAdmission() {
    if (!admission || !token || changing) return;
    setChanging(true);
    setAdmissionError("");
    try {
      setAdmission(await request<Admission>("/v1/ops/admission", token, {
        method: "PUT",
        body: JSON.stringify({ paused: !admission.paused }),
      }));
    } catch (failure) {
      setAdmissionError(errorText(failure));
    } finally {
      setChanging(false);
    }
  }

  async function lookup(value = jobId) {
    if (!admission || !token || searching) return;
    setLookupError("");
    setJob(undefined);
    const id = value.trim();
    if (!jobPattern.test(id)) {
      setLookupError("Enter a complete job ID.");
      return;
    }
    setSearching(true);
    try {
      setJob(await request<Job>(`/v1/ops/jobs/${id}`, token));
    } catch (failure) {
      setLookupError(errorText(failure));
    } finally {
      setSearching(false);
    }
  }

  return (
    <>
      {admissionError && <p role="alert">{admissionError}</p>}
      {admission && (
        <>
          <section aria-label="Job admission" className="space-y-3 rounded-xl border p-5">
            <h2 className="text-xl font-semibold">Job admission</h2>
            <p role="status">{admission.paused ? "New jobs are paused." : "Accepting new jobs."}</p>
            <p className="text-sm">Jobs that were already accepted can still finish.</p>
            <Button onClick={() => void changeAdmission()} disabled={changing}>
              {admission.paused ? "Resume new jobs" : "Pause new jobs"}
            </Button>
          </section>
          <QueueSummary token={token} inspect={(id) => { setJobId(id); void lookup(id); }} searching={searching} />
          <form className="grid gap-3 rounded-xl border p-5" onSubmit={(event) => { event.preventDefault(); void lookup(); }}>
            <label htmlFor="ops-job" className="font-medium">Job ID</label>
            <input id="ops-job" className="w-full rounded-lg border p-2" value={jobId}
              autoComplete="off" onChange={(event) => setJobId(event.target.value)} />
            <Button type="submit" disabled={searching || !jobId.trim()}>Find job</Button>
            {lookupError && <p role="alert">{lookupError}</p>}
          </form>
          {job && (
            <section aria-label="Job result" className="space-y-3 rounded-xl border p-5">
              <h2 className="text-xl font-semibold">{job.stage}</h2>
              <p>{job.status} · {Math.round(job.progress * 100)}%</p>
              <p className="break-all text-sm">{job.id}</p>
              <h3 className="font-semibold">Worker attempts</h3>
              <ul className="space-y-2 text-sm">
                {job.attempts.map((attempt) => (
                  <li key={attempt.id} className="space-y-1">
                    <p>Attempt {attempt.attempt_no} · {attempt.status}</p>
                    <p className="break-all">{attempt.id}</p>
                    {attempt.lease_expires_at && <p>Lease expires {new Date(attempt.lease_expires_at).toLocaleString()}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}

function QueueSummary({ token, inspect, searching }: {
  token: string;
  inspect: (id: string) => void;
  searching: boolean;
}) {
  const [queue, setQueue] = useState<RecordedQueue>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    request<RecordedQueue>("/v1/ops/queue", token, { signal: controller.signal })
      .then((snapshot) => { if (!controller.signal.aborted) setQueue(snapshot); })
      .catch((failure) => { if (!controller.signal.aborted) setError(errorText(failure)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, refresh]);

  return (
    <section aria-label="Recorded job queue" className="space-y-4 rounded-xl border p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Recorded job queue</h2>
        <Button type="button" variant="secondary" disabled={loading} onClick={() => {
          setLoading(true);
          setError("");
          setRefresh(value => value + 1);
        }}>Refresh queue</Button>
      </div>
      {loading && <p role="status">Loading queue…</p>}
      {error && <p role="alert">{error}{queue ? " Showing the last loaded queue." : ""}</p>}
      {queue && (
        <>
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div><dt>Waiting</dt><dd className="text-lg font-semibold">{queue.queued}</dd></div>
            <div><dt>Running</dt><dd className="text-lg font-semibold">{queue.running}</dd></div>
            <div><dt>Oldest waiting job</dt><dd className="text-lg font-semibold">
              {queue.oldest_queued_seconds === null ? "None" : processingTime(queue.oldest_queued_seconds)}
            </dd></div>
          </dl>
          <div className="space-y-2">
            <h3 className="font-semibold">Failed jobs submitted in the last 24 hours</h3>
            {queue.failures.length ? (
              <ul className="divide-y border-t">
                {queue.failures.map((failure) => (
                  <li key={failure.job_id} className="space-y-1 py-3 text-sm">
                    <p className="font-medium">{failure.stage}</p>
                    {failure.category && <p>{failureCategories[failure.category]}</p>}
                    <p className="break-all">Job {failure.job_id}</p>
                    {failure.attempt_id && <p className="break-all">Attempt {failure.attempt_id}</p>}
                    <Button type="button" variant="secondary" disabled={searching}
                      onClick={() => inspect(failure.job_id)}>Inspect failed job</Button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm">No failed jobs in this window.</p>}
          </div>
        </>
      )}
    </section>
  );
}
