"use client";

import { Link2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { acquiredJobBody, acquisitionCard, asAcquisition, submitBlocked } from "./twitch-acquisition.mjs";
import { isVisible, pollInterval } from "@/features/staging/poll-policy.mjs";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { formatTime } from "./local-project";
import { TwitchSourceRange, type SelectedRange } from "./twitch-source-range";
import { VideoSourceDetails } from "./video-source-details";

type Preview = {
  video_id: string;
  title: string;
  broadcaster_login: string;
  duration_seconds: number;
  thumbnail_url?: string | null;
};
type Recording = Preview & { created_at: string };
type RecordingsPage = { items: Recording[]; next_cursor: string | null };
type Acquisition = { state: "empty" | "pending" | "ready" | "failed"; source_id?: string | null; reason?: string | null; retryable?: boolean };
type Draft = { url: string; recording?: Recording; immediate?: boolean };

const recordingDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const twitchVOD = /^https:\/\/(?:www\.)?twitch\.tv\/videos\/[0-9]{1,24}\/?(?:\?[^\s#]*)?(?:#[^\s]*)?$/i;

function AcquisitionCard({ acquisition, starting, error, previewing, onStart }: {
  acquisition?: Acquisition; starting: boolean; error: string; previewing: boolean; onStart: () => void;
}) {
  const card = acquisitionCard(acquisition);
  const blocked = submitBlocked({ previewing, acquisition }) || starting;
  const label = card.action === "retry" ? "Try fetching again" : "Fetch from Twitch";
  return <>
    {card.message && <p role={card.state === "failed" ? "alert" : "status"}>{card.message}</p>}
    {error && <p role="alert">{error}</p>}
    {card.action !== "none" && <Button type="button" variant="secondary" disabled={blocked} onClick={onStart}>
      {starting ? "Starting…" : label}
    </Button>}
    {card.showSpinner && <p role="status" aria-live="polite">Fetching from Twitch…</p>}
    {card.state === "ready" && <p className="settings-note">This recording is ready. Choose Make clips.</p>}
  </>;
}

export function TwitchVODPreview({ endpoint, token, creatorId, onQueued }: {
  endpoint: string; token: string; creatorId: string;
  /** Called with the created job, so the card's recording lands in the list like any other source. */
  onQueued?: (job: Record<string, unknown>) => void;
}) {
  const [draft, setDraft] = useState<Draft>({ url: "" });
  const [result, setResult] = useState<Preview>();
  const [error, setError] = useState("");
  const [finding, setFinding] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [recordings, setRecordings] = useState<RecordingsPage>();
  const [acquisition, setAcquisition] = useState<Acquisition>();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  // The range the creator checked, lifted out of the child so the confirm action submits it. `null` means the
  // whole recording, which is what an unchecked or edited range means.
  const [range, setRange] = useState<SelectedRange>(null);
  const [listError, setListError] = useState("");
  const creatorPath = `${endpoint}/creators/${encodeURIComponent(creatorId)}`;
  const browseRequest = useRef<AbortController | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => browseRequest.current?.abort(), []);

  function changeDraft(next: Draft) {
    previewRequest.current?.abort();
    setResult(undefined);
    setFinding(false);
    setError("");
    setDraft(next);
  }

  useEffect(() => {
    const url = draft.url.trim();
    if (!url || draft.recording || (!draft.immediate && !twitchVOD.test(url))) return;

    const controller = new AbortController();
    previewRequest.current = controller;
    const timer = window.setTimeout(async () => {
      setFinding(true);
      try {
        const response = await request<Preview>(`${creatorPath}/twitch-vod/preview`, token,
          { method: "POST", body: JSON.stringify({ url }), signal: controller.signal });
        if (!controller.signal.aborted) setResult(response);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Couldn’t preview this video.");
      } finally {
        if (!controller.signal.aborted) setFinding(false);
      }
    }, draft.immediate ? 0 : 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [creatorPath, token, draft]);

  // Ask about the acquisition once the recording is known, then poll only while it is being fetched. The
  // interval comes from the shared rule so a background tab backs off like every other poller (Goals.md G1.5).
  //
  // `starting` is a dependency because pressing Fetch changes the acquisition, not `video_id`: without it the
  // effect never re-ran after a submit, so no poll was ever scheduled. The card then sat on "Fetching from
  // Twitch…" forever while the source had already become `ready` — the download finished and the UI never knew.
  useEffect(() => {
    // Must match what the card is actually showing: `preview` is `draft.recording ?? result`, so a browsed
    // recording counts even when no preview request ran. Polling `result` alone meant that after clicking a
    // different recording the card polled the PREVIOUS video's status and adopted its acquisition - pressing
    // Fetch on the Dec 6 recording returned an already-`ready` source belonging to another video entirely.
    const videoId = (draft.recording ?? result)?.video_id;
    if (!videoId) { setAcquisition(undefined); return; }
    const controller = new AbortController();
    let timer: number | undefined;
    const read = async () => {
      try {
        const next = await request<Acquisition>(
          `${creatorPath}/twitch-vod/status?video_id=${encodeURIComponent(videoId)}`, token,
          { signal: controller.signal });
        if (controller.signal.aborted) return;
        setAcquisition(asAcquisition(next));
        // `false` means stop asking, which the shared rule decides. Treating it as a number would spin.
        const interval = pollInterval({ active: 1, visible: isVisible() });
        if (next.state === "pending" && interval !== false) timer = window.setTimeout(read, interval);
      } catch {
        // A status failure must not break the card; the submit button stays usable.
      }
    };
    void read();
    return () => { controller.abort(); if (timer) window.clearTimeout(timer); };
  }, [creatorPath, token, draft.recording, result, starting]);

  async function startAcquisition() {
    if (!preview) return;
    setStarting(true);
    setStartError("");
    try {
      const next = await request<Acquisition>(`${creatorPath}/twitch-vod/jobs`, token, {
        method: "POST",
        body: JSON.stringify({
          url: draft.url.trim(), video_id: preview.video_id, duration_seconds: preview.duration_seconds,
          title: preview.title,
          ...(range ? { source_range: range } : {}),
        }),
      });
      setAcquisition(asAcquisition(next));
    } catch (failure) {
      setStartError(failure instanceof Error ? failure.message : "Couldn’t start fetching this recording.");
    } finally {
      setStarting(false);
    }
  }

  // The step the card promised and nothing performed: turn a finished acquisition into a job. It uses the
  // same `POST /jobs` contract an uploaded file uses, because an acquired recording is already a ready upload.
  async function makeClips() {
    const body = acquiredJobBody(acquisition, creatorId, {});
    if (!body) return;
    setStarting(true);
    setStartError("");
    try {
      const job = await request<Record<string, unknown>>(`${endpoint}/jobs`, token, {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify(body),
      });
      onQueued?.(job);
      setAcquisition({ ...acquisition, state: "empty", source_id: null });
    } catch (failure) {
      setStartError(failure instanceof Error ? failure.message : "Couldn\u2019t start the clips.");
    } finally {
      setStarting(false);
    }
  }

  async function browse(cursor?: string) {
    if (browseRequest.current) return;
    const controller = new AbortController();
    browseRequest.current = controller;
    setBrowsing(true);
    setListError("");
    try {
      const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
      const page = await request<RecordingsPage>(`${creatorPath}/twitch-vods${query}`, token,
        { signal: controller.signal });
      if (!controller.signal.aborted) {
        setRecordings((previous) => ({
          items: [...new Map([...(previous?.items ?? []), ...page.items].map((item) => [item.video_id, item])).values()],
          next_cursor: page.next_cursor === cursor ? null : page.next_cursor,
        }));
      }
    } catch (failure) {
      if (!controller.signal.aborted) setListError(failure instanceof Error ? failure.message : "Couldn’t load Twitch recordings.");
    } finally {
      browseRequest.current = null;
      if (!controller.signal.aborted) setBrowsing(false);
    }
  }

  const preview = draft.recording ?? result;
  function previewNow() {
    if (!draft.url.trim() || finding || preview) return;
    changeDraft({ url: draft.url, immediate: true });
  }

  return <div className="space-y-2">
    <div className="library-link flex-wrap">
      <Link2 size={17} aria-hidden="true" />
      <label className="sr-only" htmlFor="twitch-vod-url">Twitch recorded video link</label>
      <input ref={input} id="twitch-vod-url" type="text" inputMode="url" maxLength={500}
        placeholder="Paste a Twitch recorded video link" value={draft.url}
        onChange={(event) => changeDraft({ url: event.target.value })}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); previewNow(); } }} />
      <Button type="button" variant="secondary" disabled={finding || Boolean(preview) || !draft.url.trim()} onClick={previewNow}>
        {finding ? "Finding video…" : "Preview link"}
      </Button>
    </div>
    {finding && <p role="status">Finding Twitch recording…</p>}
    {error && <p role="alert">{error}</p>}
    {preview && <section aria-label="Twitch recording preview">
      <div className="library-attachment">
        <VideoSourceDetails title={preview.title} details={`@${preview.broadcaster_login}`}
          thumbnail={preview.thumbnail_url} duration={preview.duration_seconds} placeholder />
        <Button type="button" className="px-2" variant="quiet" aria-label="Remove Twitch recording"
          onClick={() => { changeDraft({ url: "" }); input.current?.focus(); }}><X size={16} aria-hidden="true" /></Button>
      </div>
      <TwitchSourceRange key={`${preview.video_id}:${Boolean(draft.recording)}`} path={`${creatorPath}/twitch-vod/preview`}
        token={token} url={draft.url.trim()} duration={preview.duration_seconds} onSelected={setRange} />
      <AcquisitionCard acquisition={acquisition} starting={starting} error={startError}
        previewing={finding}
        onStart={() => void startAcquisition()} />
      {acquisition?.state === "ready" && <Button type="button" disabled={starting} onClick={() => void makeClips()}>
        {starting ? "Starting\u2026" : "Make clips"}
      </Button>}
    </section>}
    {!recordings && <Button type="button" variant="secondary" disabled={browsing} onClick={() => void browse()}>
      Browse Twitch recordings
    </Button>}
    {recordings && <>
      {recordings.items.length ? <ul aria-label="Twitch recordings" className="space-y-1">
        {recordings.items.map((item) => <li key={item.video_id}>
          <Button type="button" variant="secondary" className="h-auto w-full flex-wrap justify-start gap-x-2 gap-y-1 text-left whitespace-normal"
            onClick={() => changeDraft({ url: `https://www.twitch.tv/videos/${item.video_id}`, recording: item })}>
            <strong className="min-w-0 wrap-anywhere">{item.title}</strong>
            <time dateTime={item.created_at}>{recordingDate.format(new Date(item.created_at))}</time>
            <span>{formatTime(item.duration_seconds)}</span>
          </Button>
        </li>)}
      </ul> : <p>No Twitch recordings found.</p>}
      {recordings.next_cursor && <Button type="button" variant="secondary" disabled={browsing}
        onClick={() => void browse(recordings.next_cursor ?? undefined)}>
        Load more recordings
      </Button>}
    </>}
    {browsing && <p role="status">Loading Twitch recordings…</p>}
    {listError && <p role="alert">{listError}</p>}
  </div>;
}
