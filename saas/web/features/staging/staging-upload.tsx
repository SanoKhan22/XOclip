"use client";

import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { Film, Scissors, Upload as UploadIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import {
  StagingError, type Clip, type Job, type Links, type ProcessingUsage, type RecentJob, type Upload, request, sendParts,
} from "./staging-client";

type AuthConfig = { url: string; publishable_key: string };
const text = (error: unknown) => error instanceof Error ? error.message : "Something went wrong.";

const HOSTED_HOME_RETURN = "xoclip-hosted-home-return";
const ACCOUNT_PATHS = { profile: "/settings/profile/", usage: "/usage/" } as const;
const RETURN_PATHS = new Set<string>(["1", "/videos/", ...Object.values(ACCOUNT_PATHS)]);
const PAGE_SIZE = 10;
const jobLabels: Record<Job["status"], string> = {
  queued: "Queued", running: "Processing", done: "Clips ready", failed: "Failed", cancelled: "Cancelled",
};

function processingTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes} min ${remainder} sec` : `${minutes} min`;
}

export function StagingUpload({ dashboard = false, library = false, account }: {
  dashboard?: boolean; library?: boolean; account?: keyof typeof ACCOUNT_PATHS;
}) {
  const [auth, setAuth] = useState<SupabaseClient>();
  const [session, setSession] = useState<Session | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [quotaExempt, setQuotaExempt] = useState(false);
  const [usageRecord, setUsage] = useState<{ user: string; value: ProcessingUsage }>();
  const [usageRefresh, setUsageRefresh] = useState(0);
  const [usageError, setUsageError] = useState("");
  const [profile, setProfile] = useState<{ id: string; email: string | null }>();
  const [profileRetry, setProfileRetry] = useState(0);
  const [file, setFile] = useState<File>();
  const [job, setJob] = useState<Job>();
  const [recentJobs, setRecentJobs] = useState<RecentJob[]>();
  const [historyError, setHistoryError] = useState("");
  const [historyRetry, setHistoryRetry] = useState(0);
  const [olderAvailable, setOlderAvailable] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState("");
  const [clips, setClips] = useState<Clip[]>([]);
  const [links, setLinks] = useState<Record<string, Links>>({});
  const [selectedClip, setSelectedClip] = useState<Clip>();
  const [previewError, setPreviewError] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // True when this build is served without the hosted API, which is the case on the local review port.
  const [hostedOnly, setHostedOnly] = useState(false);
  const [pollRetry, setPollRetry] = useState(0);
  const draft = useRef<{ id: string; key: string } | null>(null);
  const olderRequest = useRef<AbortController | null>(null);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const results = useRef<HTMLElement>(null);
  const user = session?.user.id;
  const usage = usageRecord?.user === user ? usageRecord?.value : undefined;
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
        const destination = sessionStorage.getItem(HOSTED_HOME_RETURN);
        if (next && location.pathname === "/staging/" && destination && RETURN_PATHS.has(destination)) {
          sessionStorage.removeItem(HOSTED_HOME_RETURN);
          location.replace(destination === "1" ? "/" : destination);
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
    if (!user || !token || account === "profile") return;
    const controller = new AbortController();
    let resetTimer: ReturnType<typeof setTimeout>;
    request<ProcessingUsage>("/v1/me/processing-usage", token, { signal: controller.signal }).then((next) => {
      if (controller.signal.aborted) return;
      setUsage({ user, value: next });
      setUsageError("");
      resetTimer = setTimeout(() => setUsageRefresh((value) => value + 1),
        Math.max(1000, Date.parse(next.resets_at) - Date.now() + 1000));
    }).catch((failure) => {
      if (!controller.signal.aborted) {
        setUsage(undefined);
        setUsageError(text(failure));
      }
    });
    return () => { controller.abort(); clearTimeout(resetTimer); };
  }, [user, token, usageRefresh, account]);

  useEffect(() => {
    if (!user || !token || account !== "profile") return;
    const controller = new AbortController();
    request<{ id: string; email: string | null }>("/v1/me/profile", token, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return;
        if (next.id !== user) throw new Error("Couldn’t verify this profile.");
        setProfile(next);
        setError("");
      })
      .catch((failure) => { if (!controller.signal.aborted) setError(text(failure)); });
    return () => controller.abort();
  }, [user, token, account, profileRetry]);

  useEffect(() => {
    if (!user || !token || account) return;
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
  }, [user, token, account]);

  useEffect(() => {
    if (!endpoint || !token) return;
    const controller = new AbortController();
    request<RecentJob[]>(`${endpoint}/jobs`, token, { signal: controller.signal })
      .then((jobs) => {
        if (controller.signal.aborted) return;
        setRecentJobs(jobs);
        const requested = library ? new URLSearchParams(location.search).get("job") : null;
        // A newly admitted job might not have a list row yet, but it already has a stable API ID.
        const byId = requested && /^[a-zA-Z0-9-]{1,64}$/.test(requested)
          ? jobs.find((row) => row.id === requested) ?? { id: requested, status: "queued" as const, stage: "Loading video…", progress: 0 }
          : undefined;
        setJob((selected) => selected ?? byId ?? jobs[0]);
        setHistoryError("");
        setOlderLoading(false);
        setOlderAvailable(jobs.length === PAGE_SIZE);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setHistoryError(text(failure));
      });
    return () => { controller.abort(); olderRequest.current?.abort(); olderRequest.current = null; };
  }, [endpoint, historyRetry, library, token]);

  const jobId = job?.id;
  useEffect(() => {
    if (selectedClip && !previewDialog.current?.open) previewDialog.current?.showModal();
  }, [selectedClip]);
  useEffect(() => () => previewRequest.current?.abort(), [jobId, token]);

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
    if (account) sessionStorage.setItem(HOSTED_HOME_RETURN, ACCOUNT_PATHS[account]);
    else if (dashboard || library) sessionStorage.setItem(HOSTED_HOME_RETURN, library ? "/videos/" : "1");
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
    setUsageError("");
    setProfile(undefined);
    setJob(undefined);
    setRecentJobs(undefined);
    setHistoryError("");
    setOlderError("");
    setOlderLoading(false);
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
      if (dashboard) location.assign(`/videos/?job=${encodeURIComponent(result.id)}`);
    } catch (failure) {
      setError(text(failure));
      if (failure instanceof StagingError && failure.status === 429) setUsageRefresh((value) => value + 1);
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  async function openClip(clip: Clip) {
    previewRequest.current?.abort();
    const controller = new AbortController();
    previewRequest.current = controller;
    if (library) {
      setSelectedClip(clip);
      setPreviewError("");
      setLinks({});
    }
    try {
      const result = await request<Links>(`${endpoint}/jobs/${jobId}/clips/${clip.id}/links`, token,
        { signal: controller.signal });
      if (!controller.signal.aborted) setLinks((current) => ({ ...current, [`${jobId}/${clip.id}`]: result }));
    } catch (failure) {
      if (!controller.signal.aborted) (library ? setPreviewError : setError)(text(failure));
    }
  }

  function closePreview() {
    previewRequest.current?.abort();
    setSelectedClip(undefined);
  }

  async function loadOlder() {
    const before = recentJobs?.at(-1)?.id;
    if (!before || olderRequest.current) return;
    const controller = new AbortController();
    olderRequest.current = controller;
    setOlderLoading(true);
    setOlderError("");
    try {
      const next = await request<RecentJob[]>(`${endpoint}/jobs?before=${encodeURIComponent(before)}`, token,
        { signal: controller.signal });
      if (controller.signal.aborted) return;
      setRecentJobs((previous) => [...(previous ?? []), ...next]);
      setOlderAvailable(next.length === PAGE_SIZE);
    } catch (failure) {
      if (!controller.signal.aborted) setOlderError(text(failure));
    } finally {
      if (olderRequest.current === controller) {
        olderRequest.current = null;
        setOlderLoading(false);
      }
    }
  }

  function selectJob(row: RecentJob) {
    if (library) results.current?.focus();
    if (row.id === jobId) return;
    setJob(row);
    setClips([]);
    setLinks({});
    setError("");
  }

  const active = job?.status === "queued" || job?.status === "running";
  const activeJobBlocksSubmission = !quotaExempt && (active
    || recentJobs?.some((row) => row.status === "queued" || row.status === "running"));
  const Content = dashboard || library ? "section" : "main";
  const selectedMedia = selectedClip && links[`${jobId}/${selectedClip.id}`];
  const signInButton = <Button onClick={() => void signIn()} disabled={!auth}>Sign in with Google</Button>;
  if (account) {
    const profilePage = account === "profile";
    return (
      <section className="video-library space-y-5">
        <header className="video-library-header"><h1>{profilePage ? "Profile" : "Processing usage"}</h1></header>
        {!session && signInButton}
        {session && (
          <div className="home-card space-y-4">
            {profilePage && profile && profile.id === user && (
              <dl className="space-y-3">
                <div><dt className="text-sm font-semibold">Verified email</dt><dd className="break-all">{profile.email ?? "Unavailable"}</dd></div>
                <div><dt className="text-sm font-semibold">Sign-in method</dt><dd>Google</dd></div>
              </dl>
            )}
            {!profilePage && usage && (
              <>
                <dl className="grid gap-4 sm:grid-cols-3">
                  <div><dt>Used today</dt><dd className="text-xl font-semibold">{processingTime(usage.used_seconds)}</dd></div>
                  <div><dt>Remaining today</dt><dd className="text-xl font-semibold">{usage.remaining_seconds === null ? "Unlimited" : processingTime(usage.remaining_seconds)}</dd></div>
                  <div><dt>Daily allowance</dt><dd className="text-xl font-semibold">{usage.limit_seconds === null ? "Unlimited" : processingTime(usage.limit_seconds)}</dd></div>
                </dl>
                <p className="text-sm">Based on the length of your recorded videos. Resets at midnight UTC.</p>
              </>
            )}
            {profilePage && !profile && !error && <p role="status">Loading your profile…</p>}
            {!profilePage && !usage && !usageError && <p role="status">Loading your processing usage…</p>}
            {!profilePage && usageError && <p role="alert">{usageError}</p>}
            <div className="flex flex-wrap gap-2">
              {profilePage && error && <Button variant="secondary" onClick={() => { setError(""); setProfileRetry((value) => value + 1); }}>Retry profile</Button>}
              {!profilePage && <Button variant="secondary" onClick={() => setUsageRefresh((value) => value + 1)}>Refresh usage</Button>}
              <Button variant="secondary" onClick={() => void signOut()}>Sign out</Button>
            </div>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    );
  }
  const accountBar = session && (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm break-all">{session.user.email}</p>
      <Button onClick={() => void signOut()} disabled={busy}>Sign out</Button>
    </div>
  );
  const form = session && (
    <form className={dashboard ? "library-composer grid gap-3" : "grid gap-3 rounded-xl border p-5"}
      onSubmit={(event) => { event.preventDefault(); void submit(); }}>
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <input id="staging-video" className="max-w-full" type="file" accept=".mp4,video/mp4"
          disabled={!recentJobs || busy || activeJobBlocksSubmission}
          onChange={(event) => { setFile(event.target.files?.[0]); draft.current = null; setError(""); }} />
        <Button type="submit" disabled={!file || !recentJobs || busy || activeJobBlocksSubmission}>
          <Scissors size={16} aria-hidden="true" /> Make clips
        </Button>
      </div>
      {progress && <p role="status">{progress}</p>}
    </form>
  );
  return (
    <Content className={dashboard ? "creator-home" : library ? "video-library space-y-6" : "mx-auto max-w-2xl space-y-6 px-5 py-12"}>
      {dashboard ? (
        <section className="home-composer">
          <h1>What do you want to clip today?</h1>
          <p>Upload an MP4 to make captioned shorts.</p>
          {session ? form : !hostedOnly && signInButton}
        </section>
      ) : library ? (
        <header className="video-library-header flex flex-wrap items-center gap-3">
          <h1>All videos</h1>
          <a className={buttonClass()} href="/"><UploadIcon size={16} aria-hidden="true" /> Upload video</a>
        </header>
      ) : (
        <header className="space-y-2">
          <p className="text-sm font-semibold">XOclip staging</p>
          <h1 className="text-3xl font-semibold">Make clips from a video</h1>
          <p className="text-sm">Upload an MP4 you have permission to use. Its clips will be generated in the cloud.</p>
        </header>
      )}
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
      ) : session ? accountBar : !dashboard && signInButton}
      {!dashboard && !library && !hostedOnly && form}
      {session && historyError && (
        <div className="space-y-2">
          <p role="alert">Couldn’t load your recent jobs. {historyError}</p>
          <Button variant="secondary" onClick={() => setHistoryRetry((value) => value + 1)}>Retry recent jobs</Button>
        </div>
      )}
      {(dashboard || library || (session && !!recentJobs?.length)) && (
        <section className="space-y-3 rounded-xl border p-5" aria-labelledby="recent-clip-jobs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="recent-clip-jobs" className="text-xl font-semibold">{library ? "Your videos" : "Recent jobs"}</h2>
            {dashboard && <a className="back-link" href="/videos/">View all videos</a>}
          </div>
          {(dashboard || library) && !session && <p className="text-sm">Sign in to see your videos.</p>}
          {(dashboard || library) && session && recentJobs?.length === 0 && <p className="text-sm">Your videos will appear here after you make clips.</p>}
          {(dashboard || library) && session && !recentJobs && !historyError && <p role="status">Loading videos…</p>}
          <ul className={library ? "saved-videos-grid" : "space-y-2"}>
            {session && recentJobs?.map((row) => library ? (
              <li key={row.id}>
                <button type="button" className="saved-video-card w-full text-left aria-pressed:border-[var(--orange)]"
                  aria-pressed={row.id === jobId} onClick={() => selectJob(row)}>
                  <span className="saved-video-cover"><Film size={28} aria-hidden="true" /></span>
                  <span className="saved-video-text"><strong>{row.filename}</strong><small>{jobLabels[row.status]}</small></span>
                </button>
              </li>
            ) : (
              <li key={row.id}>
                <Button variant={row.id === jobId ? "primary" : "secondary"} className="max-w-full break-all"
                  aria-pressed={row.id === jobId} disabled={busy} onClick={() => selectJob(row)}>
                  {row.filename} · {row.status}
                </Button>
              </li>
            ))}
          </ul>
          {library && session && olderAvailable && (
            <Button variant="secondary" disabled={olderLoading} onClick={() => void loadOlder()}>
              {olderLoading ? "Loading…" : "Load more videos"}
            </Button>
          )}
          {library && olderError && <p role="alert">{olderError}</p>}
        </section>
      )}
      {error && <p role="alert" className="rounded-lg border p-3">{error}</p>}
      {session && job && !hostedOnly && (
        <section ref={results} tabIndex={library ? -1 : undefined} className="space-y-3 rounded-xl border p-5" aria-label="Clip job">
          <h2 className="text-xl font-semibold break-all">
            {library ? recentJobs?.find((row) => row.id === job.id)?.filename ?? "Clip job" : "Clip job"}
          </h2>
          <p role="status">{job.stage || job.status}{active ? ` · ${Math.round(job.progress * 100)}%` : ""}</p>
          <p className="break-all text-sm">Job ID {job.id}</p>
          {error && <Button onClick={() => { setError(""); setPollRetry((value) => value + 1); }}>Refresh status</Button>}
          {job.status === "done" && !clips.length && <p>No clips available yet.</p>}
          <ul className={library ? "clip-grid" : "space-y-3"}>{clips.map((clip) => {
            const media = links[`${job.id}/${clip.id}`];
            return (
              <li key={clip.id} className={library ? "clip-card space-y-3 p-3" : "space-y-3 border-t pt-3"}>
                <h3 className="font-medium">{clip.title || clip.id}</h3>
                <Button onClick={() => void openClip(clip)}>{!library && media ? "Refresh clip links" : "Open clip"}</Button>
                {!library && media && (
                  <>
                    <video controls playsInline src={media.preview_url} className="max-h-96 max-w-full" />
                    <a className="block underline" href={media.download_url}>Download clip</a>
                  </>
                )}
              </li>
            );
          })}</ul>
        </section>
      )}
      {library && session && (
        <dialog ref={previewDialog} className="clip-dialog p-5 space-y-4" aria-labelledby="hosted-clip-title"
          onClose={closePreview}>
          <div className="flex flex-wrap justify-between items-center gap-3">
            <h2 id="hosted-clip-title" className="font-semibold break-all">{selectedClip?.title || selectedClip?.id}</h2>
            <Button variant="secondary" onClick={() => previewDialog.current?.close()}>Close</Button>
          </div>
          {selectedMedia ? (
            <>
              <video controls playsInline src={selectedMedia.preview_url} className="mx-auto max-h-[60dvh] max-w-full" />
              <a className={buttonClass()} href={selectedMedia.download_url}>Download clip</a>
            </>
          ) : previewError ? <p role="alert">{previewError}</p> : <p role="status">Loading clip…</p>}
        </dialog>
      )}
    </Content>
  );
}
