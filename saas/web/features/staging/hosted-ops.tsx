"use client";

import { createClient } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { request } from "./staging-client";

type AuthConfig = { url: string; publishable_key: string };
type Admission = { paused: boolean };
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
  const [admission, setAdmission] = useState<Admission>();
  const [admissionError, setAdmissionError] = useState("");
  const [lookupError, setLookupError] = useState("");
  const [jobId, setJobId] = useState("");
  const [job, setJob] = useState<Job>();
  const [changing, setChanging] = useState(false);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let unsubscribe: (() => void) | undefined;
    request<AuthConfig>("/staging/config", "", { signal: controller.signal }).then((config) => {
      if (controller.signal.aborted) return;
      const auth = createClient(config.url, config.publishable_key, {
        auth: { flowType: "pkce", storage: window.sessionStorage },
      });
      const { data } = auth.auth.onAuthStateChange((_event, session) => setToken(session?.access_token ?? ""));
      unsubscribe = () => data.subscription.unsubscribe();
    }).catch((failure) => {
      if (!controller.signal.aborted) setAdmissionError(errorText(failure));
    });
    return () => { controller.abort(); unsubscribe?.(); };
  }, []);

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

  async function lookup() {
    if (!admission || !token || searching) return;
    setLookupError("");
    setJob(undefined);
    const id = jobId.trim();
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
    <main className="mx-auto max-w-2xl space-y-6 px-5 py-12">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold">Staging operations</h1>
        <a className="underline" href="/staging/">Back to staging</a>
      </header>
      {token === "" && <p>Sign in on the <a className="underline" href="/staging/">staging page</a> in this tab, then return here.</p>}
      {admissionError && <p role="alert">{admissionError}</p>}
      {token && admission && (
        <>
          <section aria-label="Job admission" className="space-y-3 rounded-xl border p-5">
            <h2 className="text-xl font-semibold">Job admission</h2>
            <p role="status">{admission.paused ? "New jobs are paused." : "Accepting new jobs."}</p>
            <p className="text-sm">Jobs that were already accepted can still finish.</p>
            <Button onClick={() => void changeAdmission()} disabled={changing}>
              {admission.paused ? "Resume new jobs" : "Pause new jobs"}
            </Button>
          </section>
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
    </main>
  );
}
