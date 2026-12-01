"use client";

import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  StagingError, type Clip, type Job, type Links, type ProcessingUsage, type RecentJob, type Upload, request, sendParts,
} from "./staging-client";

type AuthConfig = { url: string; publishable_key: string };
const text = (error: unknown) => error instanceof Error ? error.message : "Something went wrong.";

const HOSTED_HOME_RETURN = "xoclip-hosted-home-return";

function processingTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes} min ${remainder} sec` : `${minutes} min`;
}

export function StagingUpload({ dashboard = false }: { dashboard?: boolean }) {
  const [auth, setAuth] = useState<SupabaseClient>();
  const [session, setSession] = useState<Session | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [quotaExempt, setQuotaExempt] = useState(false);
  const [usage, setUsage] = useState<ProcessingUsage>();
  const [usageRefresh, setUsageRefresh] = useState(0);
  const [file, setFile] = useState<File>();
  const [job, setJob] = useState<Job>();
  const [recentJobs, setRecentJobs] = useState<RecentJob[]>();
  const [historyError, setHistoryError] = useState("");
  const [historyRetry, setHistoryRetry] = useState(0);
  const [clips, setClips] = useState<Clip[]>([]);
  const [links, setLinks] = useState<Record<string, Links>>({});
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // True when this build is served without the hosted API, which is the case on the local review port.
  const [hostedOnly, setHostedOnly] = useState(false);
  const [pollRetry, setPollRetry] = useState(0);
  const draft = useRef<{ id: string; key: string } | null>(null);
  const user = session?.user.id;
  const token = session?.access_token ?? "";
  const endpoint = user && workspace ? `/v1/workspaces/${workspace}` : "";

  useEffect(() => {
    let dispose = () => {};
    const controller = new AbortController();
    request<AuthConfig>("/staging/config", "", { signal: controller.signal }).then((config) => {
      if (controller.signal.aborted) return;
      const client = createClient(config.url, config.publishable_key, {
        auth: { flowType: "pkce", storage: window.sessionStorage },
      });
      const { data } = client.auth.onAuthStateChange((_event, next) => {
        if (next && location.pathname === "/staging/" && sessionStorage.getItem(HOSTED_HOME_RETURN) === "1") {
          sessionStorage.removeItem(HOSTED_HOME_RETURN);
          location.replace("/");
          return;
        }
        setSession(next);
      });
      dispose = () => data.subscription.unsubscribe();
      setAuth(client);
      const query = new URLSearchParams(location.search);
      const authError = query.get("error_description");
      if (authError) {
        sessionStorage.removeItem(HOSTED_HOME_RETURN);
        setError(authError);
        history.replaceState(null, "", "/staging/");
      }
    }).catch((failure) => {
      if (controller.signal.aborted) return;
      // The staging page only works where the hosted API is served: sign-in, R2 uploads and Modal rendering.
      // On a local build there is no /staging/config at all, so say so plainly instead of showing "failed (404)".
      if (failure instanceof StagingError && failure.status === 404) { setHostedOnly(true); return; }
      setError(text(failure));
    });
    return () => { controller.abort(); dispose(); };
  }, []);

  useEffect(() => {
    if (!user || !token) return;
    const controller = new AbortController();
    let resetTimer: ReturnType<typeof setTimeout>;
    request<ProcessingUsage>("/v1/me/processing-usage", token, { signal: controller.signal }).then((next) => {
      if (controller.signal.aborted) return;
      setUsage(next);
      resetTimer = setTimeout(() => setUsageRefresh((value) => value + 1),
        Math.max(1000, Date.parse(next.resets_at) - Date.now() + 1000));
    }).catch(() => {
      if (!controller.signal.aborted) setUsage(undefined);
    });
    return () => { controller.abort(); clearTimeout(resetTimer); };
  }, [user, token, usageRefresh]);

  useEffect(() => {
    if (!user || !token) return;
    const controller = new AbortController();
    request<{ id: string; job_quota_exempt?: boolean }>("/v1/workspaces/personal", token, {
      method: "POST", signal: controller.signal,
    }).then(({ id, job_quota_exempt }) => {
      if (controller.signal.aborted) return;
      setWorkspace(id);
      setQuotaExempt(job_quota_exempt === true);
    }).catch((failure) => {
      if (controller.signal.aborted) return;
      setQuotaExempt(false);
      setError(text(failure));
    });
    return () => controller.abort();
  }, [user, token]);

  useEffect(() => {
    if (!endpoint || !token) return;
    const controller = new AbortController();
    request<RecentJob[]>(`${endpoint}/jobs`, token, { signal: controller.signal })
      .then((jobs) => {
        if (controller.signal.aborted) return;
        setRecentJobs(jobs);
        setJob((selected) => selected ?? jobs[0]);
        setHistoryError("");
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setHistoryError(text(failure));
      });
    return () => controller.abort();
  }, [endpoint, historyRetry, token]);

  const jobId = job?.id;
  useEffect(() => {
    if (!endpoint || !token || !jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const path = `${endpoint}/jobs/${jobId}`;
    async function poll() {
      try {
        const next = await request<Job>(path, token, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setJob(next);
        setRecentJobs((previous) => previous?.map((row) => row.id === next.id ? { ...row, ...next } : row));
        if (next.status === "done") {
          const result = await request<Clip[]>(`${path}/clips`, token, { signal: controller.signal });
          if (!controller.signal.aborted) setClips(result);
        } else if (next.status === "queued" || next.status === "running") {
          timer = setTimeout(poll, 2500);
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(text(failure));
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [endpoint, jobId, pollRetry, token]);

  async function signIn() {
    if (!auth) return;
    setError("");
    if (dashboard) sessionStorage.setItem(HOSTED_HOME_RETURN, "1");
    else sessionStorage.removeItem(HOSTED_HOME_RETURN);
    const { error: failure } = await auth.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${location.origin}/staging/`, queryParams: { prompt: "select_account" } },
    });
    if (failure) {
      sessionStorage.removeItem(HOSTED_HOME_RETURN);
      setError(failure.message);
    }
  }

  async function signOut() {
    if (!auth) return;
    const { error: failure } = await auth.auth.signOut({ scope: "local" });
    if (failure) {
      setError(failure.message);
      return;
    }
    setWorkspace("");
    setQuotaExempt(false);
    setUsage(undefined);
    setJob(undefined);
    setRecentJobs(undefined);
    setHistoryError("");
    setFile(undefined);
    setClips([]);
    setLinks({});
    setError("");
    setProgress("");
    draft.current = null;
  }

  async function submit() {
    if (!file || !endpoint || !token || busy) return;
    setBusy(true);
    setError("");
    setProgress("Preparing upload…");
    const uploads = `${endpoint}/uploads`;
    const selected = draft.current ?? { id: "", key: crypto.randomUUID() };
    draft.current = selected;
    try {
      const upload = selected.id
        ? await request<Upload>(`${uploads}/${selected.id}`, token)
        : await request<Upload>(uploads, token, {
          method: "POST", body: JSON.stringify({ filename: file.name, size: file.size }),
        });
      selected.id = upload.id;
      const path = `${uploads}/${upload.id}`;
      if (upload.status === "pending") {
        await sendParts(path, token, upload, file, (sent) => {
          setProgress(`Uploading ${Math.round(100 * sent / file.size)}%`);
        });
        setProgress("Verifying video…");
        await request<Upload>(`${path}/finalize`, token, { method: "POST" });
      } else if (upload.status === "ready" && upload.source_seconds === null) {
        await request<Upload>(`${path}/finalize`, token, { method: "POST" });
      } else if (upload.status !== "ready") {
        draft.current = null;
        throw new Error("That upload expired or was rejected. Choose a valid MP4 and try again.");
      }
      const result = await request<Job>(`${endpoint}/jobs`, token, {
        method: "POST",
        headers: { "Idempotency-Key": selected.key },
        body: JSON.stringify({ source_id: upload.id }),
      });
      setJob(result);
      setRecentJobs((previous) => [
        { ...result, filename: file.name },
        ...(previous ?? []).filter((row) => row.id !== result.id),
      ].slice(0, 10));
      setClips([]);
      setLinks({});
      draft.current = null;
      setUsageRefresh((value) => value + 1);
    } catch (failure) {
      setError(text(failure));
      if (failure instanceof StagingError && failure.status === 429) setUsageRefresh((value) => value + 1);
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  async function openClip(clip: Clip) {
    try {
      const result = await request<Links>(`${endpoint}/jobs/${jobId}/clips/${clip.id}/links`, token);
      setLinks((current) => ({ ...current, [`${jobId}/${clip.id}`]: result }));
    } catch (failure) {
      setError(text(failure));
    }
  }

  const active = job?.status === "queued" || job?.status === "running";
  const activeJobBlocksSubmission = active && !quotaExempt;
  const Content = dashboard ? "section" : "main";
  return (
    <Content className={dashboard ? "mx-auto max-w-2xl space-y-6" : "mx-auto max-w-2xl space-y-6 px-5 py-12"}>
      <header className="space-y-2">
        {!dashboard && <p className="text-sm font-semibold">XOclip staging</p>}
        <h1 className="text-3xl font-semibold">Make clips from a video</h1>
        <p className="text-sm">Upload an MP4 you have permission to use. Its clips will be generated in the cloud.</p>
      </header>
      {hostedOnly ? (
        <div className="grid gap-3 rounded-xl border p-5">
          <p className="font-medium">This page runs on the cloud staging site only.</p>
          <p className="text-sm">
            Signing in, private R2 uploads and Modal clip generation need the hosted API, which this local build does
            not serve. The rest of this dashboard works locally; open the cloud staging site to test hosted clips.
          </p>
          <p className="text-sm">
            Local dashboard: <a className="underline" href="http://127.0.0.1:8769/">127.0.0.1:8769</a> ·
            Cloud staging: <span className="break-all">sanokhan22--xoclip-staging.us-east.modal.run/staging/</span>
          </p>
        </div>
      ) : !session && <Button onClick={() => void signIn()} disabled={!auth}>Sign in with Google</Button>}
      {session && !hostedOnly && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">{session.user.email}</p>
            <Button onClick={() => void signOut()} disabled={busy}>Sign out</Button>
          </div>
          <form className="grid gap-3 rounded-xl border p-5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            {usage && usage.remaining_seconds !== null && usage.limit_seconds !== null && (
              <p className="text-sm" aria-live="polite">
                <strong>{processingTime(usage.remaining_seconds)} remaining today</strong>
                {" · "}{processingTime(usage.used_seconds)} used of {processingTime(usage.limit_seconds)}.
                {" "}The allowance is based on your source video length and resets at midnight UTC.
              </p>
            )}
            {usage && quotaExempt && (
              <p className="text-sm">{processingTime(usage.used_seconds)} of source video used today. Admin access.</p>
            )}
            <label htmlFor="staging-video" className="font-medium">Video file</label>
            <input id="staging-video" type="file" accept=".mp4,video/mp4" disabled={!recentJobs || busy || activeJobBlocksSubmission}
              onChange={(event) => { setFile(event.target.files?.[0]); draft.current = null; setError(""); }} />
            <Button type="submit" disabled={!file || !recentJobs || busy || activeJobBlocksSubmission}>Make clips</Button>
            {progress && <p role="status">{progress}</p>}
          </form>
        </>
      )}
      {session && historyError && (
        <div className="space-y-2">
          <p role="alert">Couldn’t load your recent jobs. {historyError}</p>
          <Button variant="secondary" onClick={() => setHistoryRetry((value) => value + 1)}>Retry recent jobs</Button>
        </div>
      )}
      {(dashboard || (session && !!recentJobs?.length)) && (
        <section className="space-y-3 rounded-xl border p-5" aria-labelledby="recent-clip-jobs">
          <h2 id="recent-clip-jobs" className="text-xl font-semibold">Recent jobs</h2>
          {dashboard && !session && <p className="text-sm">Sign in to see your past jobs.</p>}
          {dashboard && session && recentJobs?.length === 0 && <p className="text-sm">Your videos will appear here after you make clips.</p>}
          {dashboard && session && !recentJobs && !historyError && <p role="status">Loading recent jobs…</p>}
          <ul className="space-y-2">
            {session && recentJobs?.map((row) => (
              <li key={row.id}>
                <Button variant={row.id === jobId ? "primary" : "secondary"} className="max-w-full break-all"
                  aria-pressed={row.id === jobId} disabled={busy} onClick={() => {
                    if (row.id === jobId) return;
                    setJob(row);
                    setClips([]);
                    setLinks({});
                    setError("");
                  }}>
                  {row.filename} · {row.status}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {error && <p role="alert" className="rounded-lg border p-3">{error}</p>}
      {session && job && !hostedOnly && (
        <section className="space-y-3 rounded-xl border p-5" aria-label="Clip job">
          <h2 className="text-xl font-semibold">Clip job</h2>
          <p role="status">{job.stage || job.status}{active ? ` · ${Math.round(job.progress * 100)}%` : ""}</p>
          <p className="break-all text-sm">Job ID {job.id}</p>
          {error && <Button onClick={() => { setError(""); setPollRetry((value) => value + 1); }}>Refresh status</Button>}
          {job.status === "done" && !clips.length && <p>No clips available yet.</p>}
          {clips.map((clip) => {
            const media = links[`${job.id}/${clip.id}`];
            return (
              <article key={clip.id} className="space-y-3 border-t pt-3">
                <h3 className="font-medium">{clip.title || clip.id}</h3>
                <Button onClick={() => void openClip(clip)}>{media ? "Refresh clip links" : "Open clip"}</Button>
                {media && (
                  <>
                    <video controls playsInline src={media.preview_url} className="max-h-96 max-w-full" />
                    <a className="block underline" href={media.download_url}>Download clip</a>
                  </>
                )}
              </article>
            );
          })}
        </section>
      )}
    </Content>
  );
}
