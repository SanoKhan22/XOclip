"use client";

import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type Clip, type Job, type Links, type Upload, request, sendParts } from "./staging-client";

type AuthConfig = { url: string; publishable_key: string };
const text = (error: unknown) => error instanceof Error ? error.message : "Something went wrong.";

export function StagingUpload() {
  const [auth, setAuth] = useState<SupabaseClient>();
  const [session, setSession] = useState<Session | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [file, setFile] = useState<File>();
  const [job, setJob] = useState<Job>();
  const [clips, setClips] = useState<Clip[]>([]);
  const [links, setLinks] = useState<Record<string, Links>>({});
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pollRetry, setPollRetry] = useState(0);
  const draft = useRef<{ id: string; key: string } | null>(null);
  const user = session?.user.id;
  const token = session?.access_token ?? "";
  const endpoint = workspace ? `/v1/workspaces/${workspace}` : "";

  useEffect(() => {
    let dispose = () => {};
    const controller = new AbortController();
    request<AuthConfig>("/staging/config", "", { signal: controller.signal }).then((config) => {
      if (controller.signal.aborted) return;
      const client = createClient(config.url, config.publishable_key, {
        auth: { flowType: "pkce", storage: window.sessionStorage },
      });
      const { data } = client.auth.onAuthStateChange((_event, next) => setSession(next));
      dispose = () => data.subscription.unsubscribe();
      setAuth(client);
      const query = new URLSearchParams(location.search);
      const authError = query.get("error_description");
      if (authError) {
        setError(authError);
        history.replaceState(null, "", "/staging/");
      }
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(text(failure));
    });
    return () => { controller.abort(); dispose(); };
  }, []);

  useEffect(() => {
    if (!user || !token) return;
    const controller = new AbortController();
    request<{ id: string }>("/v1/workspaces/personal", token, { method: "POST", signal: controller.signal })
      .then(({ id }) => { if (!controller.signal.aborted) setWorkspace(id); })
      .catch((failure) => { if (!controller.signal.aborted) setError(text(failure)); });
    return () => controller.abort();
  }, [user, token]);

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
    const { error: failure } = await auth.auth.signInWithOAuth({
      provider: "google", options: { redirectTo: `${location.origin}/staging/` },
    });
    if (failure) setError(failure.message);
  }

  async function signOut() {
    if (!auth) return;
    const { error: failure } = await auth.auth.signOut({ scope: "local" });
    if (failure) {
      setError(failure.message);
      return;
    }
    setWorkspace("");
    setJob(undefined);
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
      setClips([]);
      setLinks({});
      draft.current = null;
    } catch (failure) {
      setError(text(failure));
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  async function openClip(clip: Clip) {
    try {
      const result = await request<Links>(`${endpoint}/jobs/${jobId}/clips/${clip.id}/links`, token);
      setLinks((current) => ({ ...current, [clip.id]: result }));
    } catch (failure) {
      setError(text(failure));
    }
  }

  const active = job?.status === "queued" || job?.status === "running";
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-5 py-12">
      <header className="space-y-2">
        <p className="text-sm font-semibold">XOclip staging</p>
        <h1 className="text-3xl font-semibold">Make clips from a video</h1>
        <p className="text-sm">Upload an MP4 you have permission to use. Its clips will be generated in the cloud.</p>
      </header>
      {!session && <Button onClick={() => void signIn()} disabled={!auth}>Sign in with Google</Button>}
      {session && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">{session.user.email}</p>
            <Button onClick={() => void signOut()} disabled={busy}>Sign out</Button>
          </div>
          <form className="grid gap-3 rounded-xl border p-5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <label htmlFor="staging-video" className="font-medium">Video file</label>
            <input id="staging-video" type="file" accept=".mp4,video/mp4" disabled={!workspace || busy || active}
              onChange={(event) => { setFile(event.target.files?.[0]); draft.current = null; setError(""); }} />
            <Button type="submit" disabled={!file || !workspace || busy || active}>Make clips</Button>
            {progress && <p role="status">{progress}</p>}
          </form>
        </>
      )}
      {error && <p role="alert" className="rounded-lg border p-3">{error}</p>}
      {job && (
        <section className="space-y-3 rounded-xl border p-5" aria-label="Clip job">
          <h2 className="text-xl font-semibold">Clip job</h2>
          <p role="status">{job.stage || job.status}{active ? ` · ${Math.round(job.progress * 100)}%` : ""}</p>
          <p className="break-all text-sm">Job ID {job.id}</p>
          {error && <Button onClick={() => { setError(""); setPollRetry((value) => value + 1); }}>Refresh status</Button>}
          {job.status === "done" && !clips.length && <p>No clips available yet.</p>}
          {clips.map((clip) => (
            <article key={clip.id} className="space-y-3 border-t pt-3">
              <h3 className="font-medium">{clip.title || clip.id}</h3>
              <Button onClick={() => void openClip(clip)}>{links[clip.id] ? "Refresh clip links" : "Open clip"}</Button>
              {links[clip.id] && (
                <>
                  <video controls playsInline src={links[clip.id].preview_url} className="max-h-96 max-w-full" />
                  <a className="block underline" href={links[clip.id].download_url}>Download clip</a>
                </>
              )}
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
