"use client";

import { Folder, Heart, Scissors, Send } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { saveHostedItem, type HostedMarks } from "@/features/staging/hosted-marks";
import { processingTime, useProcessingUsage } from "@/features/staging/hosted-session";
import { useHostedRemake, type HostedRemake } from "@/features/staging/hosted-remake";
import { postLocal, type LocalLibrary } from "./local-library";
import { panelShows, type SurfaceOwnership } from "./inspector-ownership";
import type { LocalClip, LocalJob } from "./local-project";
import type { UploadLimits } from "./local-upload";

type Account = { id: string; name: string; label?: string };
type Data = { options: Pick<UploadLimits, "styles" | "layouts">; accounts: Account[]; library: LocalLibrary };

async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Couldn’t load the clip controls.");
  return response.json();
}

export function LocalClipControls({ jobId, clip, updateJob, cloudPending = false, hostedMarks, hostedRemake, hideReason = false, owned = {} }: { owned?: SurfaceOwnership; hideReason?: boolean; hostedRemake?: HostedRemake; hostedMarks?: HostedMarks; cloudPending?: boolean; jobId: string; clip: LocalClip; updateJob?: (job: LocalJob) => void }) {
  const remake = useHostedRemake(hostedRemake, jobId, clip.id);
  const balance = useProcessingUsage(hostedRemake?.token ?? "", hostedRemake?.endpoint);
  const jobPath = `/api/jobs/${encodeURIComponent(jobId)}`;
  const clipKey = `c:${jobId}.${clip.id}`;
  const [data, setData] = useState<Data | undefined>(() => cloudPending ? {
    options: { styles: clip.style ? { [clip.style]: clip.style } : {}, layouts: clip.layout ? { [clip.layout]: clip.layout } : {} },
    accounts: [], library: { favourites: [], collections: [] },
  } : undefined);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const latestFavourite = useRef(0);
  const [accounts, setAccounts] = useState<string[]>([]);
  const [confirmPost, setConfirmPost] = useState(false);
  const [showCollections, setShowCollections] = useState(false);
  const [collections, setCollections] = useState<string[]>([]);
  const [name, setName] = useState("");

  useEffect(() => {
    if (cloudPending) return;
    const controller = new AbortController();
    const signal = controller.signal;
    Promise.all([
      read<Data["options"]>("/api/status", signal),
      read<Account[]>("/api/accounts", signal),
      read<LocalLibrary>("/api/library", signal),
    ]).then(([options, accounts, library]) => {
      if (!signal.aborted) setData({ options, accounts, library });
    }, () => {
      if (!signal.aborted) setLoadError(true);
    });
    return () => controller.abort();
  }, [attempt, cloudPending]);

  const rendering = clip.status === "queued" || clip.status === "rendering";

  async function act(action: () => Promise<string>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      setMessage({ text: await action(), error: false });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "XOclip couldn’t complete the request.", error: true });
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function storeLibrary(library: LocalLibrary) {
    setData((current) => current && { ...current, library });
  }

  /** What was last written, so a blur with no edit writes nothing. */
  const detailsSaved = useRef({ title: clip.title, description: clip.description });

  /** Write the title and description. The decision to call this at all lives in `ClipFields`, next to the inputs. */
  function saveDetails(form: HTMLFormElement) {
    if (!hostedRemake) return;
    const fields = new FormData(form);
    const title = String(fields.get("title") ?? "").trim();
    const description = String(fields.get("description") ?? "");
    if (!title) return;
    void act(async () => {
      await hostedRemake.saveDetails(clip.id, { title, description });
      return "Clip details saved.";
    });
  }

  function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const changes = Object.fromEntries(fields.entries());
    void act(async () => {
      if (hostedRemake) {
        const { facecam_ratio, ...values } = changes;
        try {
          await remake.submit({ ...values, start: Number(fields.get("start")), end: Number(fields.get("end")),
            captions: fields.has("captions"), facecam_ratio: facecam_ratio ? Number(facecam_ratio) : undefined });
        } finally {
          balance.refresh();
        }
        return "";
      }
      const job = await postLocal<LocalJob>(`${jobPath}/clips/${encodeURIComponent(clip.id)}/render`, {
        ...changes, captions: fields.has("captions"), start: Number(fields.get("start")), end: Number(fields.get("end")),
      });
      updateJob?.(job);
      return "Clip changes saved. Re-making the clip…";
    });
  }

  function submitPost(now: boolean) {
    if (!accounts.length) {
      setMessage({ text: "Tick at least one account first.", error: true });
      return;
    }
    void act(async () => {
      await postLocal("/api/posts", { job: jobId, clip: clip.id, accounts, now });
      setConfirmPost(false);
      // The write has already succeeded. A status read failure must not look like a failed post.
      try { updateJob?.(await read<LocalJob>(jobPath)); } catch { /* Leave the prior status visible until reload. */ }
      return now ? "Posting now." : "Added to the queue.";
    });
  }

  const library = hostedMarks?.library ?? data?.library;
  const marksDisabled = busy || Boolean(cloudPending && (!hostedMarks?.library || hostedMarks.saving));

  async function saveCollections() {
    if (!library) return "";
    for (const collection of library.collections) {
      const wasIn = collection.clips.includes(clipKey);
      const shouldBeIn = collections.includes(collection.id);
      if (wasIn === shouldBeIn) continue;
      if (hostedMarks) await saveHostedItem(hostedMarks, clipKey, shouldBeIn, collection.id);
      else storeLibrary(await postLocal<LocalLibrary>(`/api/collections/${encodeURIComponent(collection.id)}/clips`,
        shouldBeIn ? { add: [clipKey] } : { remove: [clipKey] }));
    }
    setShowCollections(false);
    return "Clip collections saved.";
  }

  async function createCollection() {
    const created = hostedMarks ? await hostedMarks.save("/collections", "POST", { name: name.trim() })
      : await postLocal<LocalLibrary>("/api/collections", { name: name.trim() });
    storeLibrary(created);
    const collection = created.collections.find((item) => item.name === name.trim());
    if (!collection) throw new Error("Collection was created. Open it to add this clip.");
    if (hostedMarks) await saveHostedItem(hostedMarks, clipKey, true, collection.id);
    else storeLibrary(await postLocal<LocalLibrary>(`/api/collections/${encodeURIComponent(collection.id)}/clips`, { add: [clipKey] }));
    setName("");
    setShowCollections(false);
    return "Collection created and clip added.";
  }

  if (!data) return loadError ? (
    <div><p role="alert">Couldn’t load the clip controls.</p>
      <Button type="button" className="mt-2" onClick={() => { setLoadError(false); setAttempt(attempt + 1); }}>Try again</Button>
    </div>
  ) : <p role="status">Loading clip controls…</p>;

  const isFavourite = library?.favourites.includes(clipKey) ?? false;

  async function toggleFavourite() {
    const feedback = isFavourite ? "Removed from favourites." : "Added to favourites.";
    if (!hostedMarks) {
      await act(async () => {
        storeLibrary(await postLocal<LocalLibrary>("/api/library/favourite", isFavourite ? { remove: [clipKey] } : { add: [clipKey] }));
        return feedback;
      });
      return;
    }
    const intent = ++latestFavourite.current;
    setMessage(undefined);
    try {
      await saveHostedItem(hostedMarks, clipKey, !isFavourite);
      if (intent === latestFavourite.current) setMessage({ text: feedback, error: false });
    } catch (error) {
      if (intent === latestFavourite.current) {
        setMessage({ text: error instanceof Error ? error.message : "XOclip couldn’t complete the request.", error: true });
      }
    }
  }
  return (
    <div className="local-clip-controls">
      {!hideReason && clip.reason && <p className="clip-reason">{clip.reason}</p>}
      <form className="clip-edit-fields" onSubmit={submitEdit} method="post">
        <ClipFields key={`${clip.start}:${clip.end}:${remake.published}`} clip={clip} options={remake.options ?? data.options} owned={owned}
          onSaveDetails={hostedRemake ? saveDetails : undefined} saved={detailsSaved} remaining={balance.usage?.remaining_seconds}
          balanceError={Boolean(balance.error)} disabled={busy || rendering || remake.active || (cloudPending && !remake.available)} />
        <Button type="submit" variant="secondary" disabled={busy || rendering || remake.active || (cloudPending && !remake.available)}>
          <Scissors size={15} aria-hidden="true" /> Export clip
        </Button>
      </form>
      {remake.active && <p role="status">Remaking clip…</p>}
      {remake.published && <p role="status">Replacement clip ready.</p>}
      {remake.status === "failed" && <p role="alert">Couldn’t remake this clip. The existing clip is still available.</p>}
      {remake.error && <p role="alert">{remake.error} {!remake.active && <Button onClick={remake.retry}>Try again</Button>}</p>}
      <fieldset className="contents" disabled={cloudPending} title={cloudPending ? "Connecting to cloud" : undefined}>
      <section className="clip-control-section">
        <h3>Post it</h3>
        <PostStatuses posts={Object.values(clip.posts ?? {})} />
        {cloudPending || data.accounts.length ? (
          <>
            <fieldset disabled={busy || rendering || confirmPost} className="clip-account-picker">
              <legend className="sr-only">Posting accounts</legend>
              {data.accounts.map(({ id, name, label }) => (
                <label key={id}><input type="checkbox" checked={accounts.includes(id)} onChange={(event) => {
                  setAccounts(event.target.checked ? [...accounts, id] : accounts.filter((item) => item !== id));
                }} /> {name}{label && <small>{label}</small>}</label>
              ))}
            </fieldset>
            {confirmPost ? (
              <div className="storage-note">
                <p>Post now? This clip goes to {accounts.length} {accounts.length === 1 ? "account" : "accounts"} straight away.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button type="button" disabled={busy} onClick={() => submitPost(true)}>Confirm post now</Button>
                  <Button type="button" variant="quiet" disabled={busy} onClick={() => setConfirmPost(false)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={busy || clip.status !== "done"} onClick={() => {
                  if (accounts.length) setConfirmPost(true);
                  else setMessage({ text: "Tick at least one account first.", error: true });
                }}><Send size={15} aria-hidden="true" /> Post now</Button>
                <Button type="button" variant="secondary" disabled={busy || clip.status !== "done"} onClick={() => submitPost(false)}>Add to queue</Button>
              </div>
            )}
          </>
        ) : <p>No accounts connected yet. <Link className="underline" href="/settings/apps/">Connect one in Settings</Link>.</p>}
      </section>
      </fieldset>
      <section className="clip-control-section">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" disabled={marksDisabled} aria-pressed={isFavourite}
            onClick={() => void toggleFavourite()}><Heart size={15} fill={isFavourite ? "currentColor" : "none"} aria-hidden="true" /> {isFavourite ? "Remove from favourites" : "Add to favourites"}</Button>
          <Button type="button" variant="secondary" disabled={marksDisabled} aria-expanded={showCollections} onClick={() => {
            setCollections((library?.collections ?? []).filter(({ clips }) => clips.includes(clipKey)).map(({ id }) => id));
            setShowCollections(!showCollections);
          }}><Folder size={15} aria-hidden="true" /> Add to a collection</Button>
        </div>
        {showCollections && <div className="storage-note clip-edit-fields">
          <h3>Add this clip to a collection</h3>
          {(library?.collections.length ?? 0) ? (
            <fieldset className="clip-account-picker" disabled={busy}>
              <legend className="sr-only">Collections</legend>
              {library?.collections.map((item) => (
                <label key={item.id}><input type="checkbox" checked={collections.includes(item.id)} onChange={(event) => {
                  setCollections(event.target.checked ? [...collections, item.id] : collections.filter((id) => id !== item.id));
                }} /> {item.name}</label>
              ))}
            </fieldset>
          ) : <p>No collections yet. Make one to start grouping clips.</p>}
          <div className="flex flex-wrap gap-2">
            {(library?.collections.length ?? 0) > 0 && <Button type="button" disabled={busy} onClick={() => void act(saveCollections)}>Done</Button>}
            <Button type="button" variant="quiet" disabled={busy} onClick={() => setShowCollections(false)}>Cancel</Button>
          </div>
          <form className="clip-edit-fields" method="post" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void act(createCollection); }}>
            <label>New collection name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required disabled={busy} /></label>
            <Button type="submit" variant="secondary" disabled={busy}>New collection</Button>
          </form>
        </div>}
      </section>
      {message?.text && <p className="storage-note" role={message.error ? "alert" : "status"}>{message.text}</p>}
    </div>
  );
}

function ClipFields({ clip, options, disabled, onSaveDetails, saved, remaining, balanceError, owned }: {
  clip: LocalClip; options: Data["options"]; disabled: boolean;
  onSaveDetails?: (form: HTMLFormElement) => void;
  /** The title/description last written, so an unchanged blur sends nothing. Owned by the parent so it survives a re-render. */
  saved?: { current: { title: string | undefined; description: string | undefined } };
  remaining?: number | null; balanceError: boolean; owned: SurfaceOwnership;
}) {
  /**
   * Save the title and description when the field is left, if anything actually changed.
   *
   * Two guards, both because this fires on every blur rather than on a deliberate press:
   *   - an unchanged value sends nothing, so tabbing through the dialog is not a burst of identical writes;
   *   - an empty title is NOT saved and NOT an error. The old button refused with "Enter a title before saving details",
   *     which is right for a press the creator chose; for an automatic save that message would appear because someone
   *     cleared the field to retype it, and a clip needs a title, so the stored one simply stands.
   */
  function autoSaveDetails(form: HTMLFormElement | null) {
    if (!form || !onSaveDetails || !saved) return;
    const fields = new FormData(form);
    const title = String(fields.get("title") ?? "").trim();
    const description = String(fields.get("description") ?? "");
    if (!title) return;
    if (title === saved.current.title && description === saved.current.description) return;
    saved.current = { title, description };
    onSaveDetails(form);
  }
  // The catalogues come from `GET …/clip-options`, and a failed request leaves them undefined. Dereferencing that
  // threw "Cannot convert undefined or null to object" and took the WHOLE review page to its error boundary - so one
  // failed options call made the clip uneditable and unexportable. The defaults are the renderer's own lists, so a
  // degraded page still offers choices that can actually be drawn.
  // Caption styles are no longer used here - the control moved to `QuickLayout`, which owns the document. Only the
  // layout/facecam fields remain, and they still need their fallback.
  const layouts = options?.layouts ?? FALLBACK_LAYOUTS;
  const [captions, setCaptions] = useState(clip.captions !== false);
  const [layout, setLayout] = useState(clip.layout || "blur");
  const [mode, setMode] = useState(clip.facecam_mode || "overlay");
  const [start, setStart] = useState(clip.start);
  const [end, setEnd] = useState(clip.end);
  const centiseconds = Math.round(end * 100) - Math.round(start * 100);
  const estimate = centiseconds >= 300 && centiseconds <= 18000 ? Math.ceil(centiseconds / 100) : null;
  return (
    <fieldset className="clip-edit-fields" disabled={disabled}>
      <legend>On the video</legend>
      {/* NOT here. The hook is a DOCUMENT field now, owned by `QuickLayout` and the editor rail, and this form posts the
          FLAT remake payload - which the renderer uses only as a fallback. Two writers is how the caption-style duplicate
          drifted, and it gave the dialog two `input[name="hook"]` elements. */}
      {/* The clip's own words, in one place: the hook above (owned by QuickLayout) and these two, directly under it, rather
          than buried past the facecam and trim fields where they used to sit. The owner asked for "all the fill-in text like
          hook, description, and title in the same place".
          These save THEMSELVES. "Save details" is gone, and the button was doing work the rest of this dialog already does
          without one. Blur rather than every keystroke: a save is a request, and a title typed at 40 words a minute would be
          200 of them. Enter commits immediately so a keyboard user does not have to click away. */}
      <h3>Post text</h3>
      <label>Title<input name="title" defaultValue={clip.title} maxLength={100}
        onBlur={(event) => autoSaveDetails(event.currentTarget.form)}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} /></label>
      <label>Description<textarea name="description" rows={2} defaultValue={clip.description} maxLength={2000}
        onBlur={(event) => autoSaveDetails(event.currentTarget.form)} /></label>
      <label className="clip-option-check"><input type="checkbox" name="captions" checked={captions}
        onChange={(event) => setCaptions(event.target.checked)} /> Generate captions</label>
      <div className="clip-edit-pair">
        {/* Caption style is NOT here. This form posts the flat remake payload (`{start, end, style, layout}`), while the
            render and the preview read `clip_edits.document.geometry.caption_style` - so this control changed a value
            nothing reads, which is why it appeared to do nothing. The control now lives in `QuickLayout`, which owns the
            document and writes a revision. One setting, one writer. */}
        {panelShows(owned, "layout") && <label>Layout<select name="layout" value={layout} onChange={(event) => setLayout(event.target.value)}>
          {Object.entries(layouts).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>}
      </div>
      {/* Two independent reasons to hide, and they were once collapsed into one. `layout !== "gameplay"` is about
          relevance: these options only mean anything for that layout. `panelShows(owned, "facecam")` is about ownership,
          and no other surface offers them - so sharing the `layout` key hid them in BOTH editors and left the facecam
          unconfigurable everywhere. */}
      <div hidden={panelShows(owned, "facecam") === false || layout !== "gameplay"} className="clip-edit-fields">
        <label>Facecam arrangement<select name="facecam_mode" value={mode} onChange={(event) => setMode(event.target.value)}>
          <option value="overlay">Corner overlay</option><option value="split">Separate panels</option>
        </select></label>
        <label hidden={mode !== "overlay"}>Facecam corner<select name="facecam_corner" defaultValue={clip.facecam_corner || "top-right"}>
          <option value="top-left">Top left</option><option value="top-right">Top right</option>
          <option value="bottom-left">Bottom left</option><option value="bottom-right">Bottom right</option>
        </select></label>
        <div hidden={mode !== "split"} className="clip-edit-pair">
          <label>Facecam panel<select name="facecam_side" defaultValue={clip.facecam_side || "top"}>
            <option value="top">Top</option><option value="bottom">Bottom</option>
          </select></label>
          <label>Facecam / gameplay<select name="facecam_ratio" defaultValue={clip.facecam_ratio ?? 30}>
            <option value="30">30% / 70%</option><option value="50">50% / 50%</option><option value="70">70% / 30%</option>
          </select></label>
        </div>
      </div>
      <div className="clip-edit-pair">
        <label>Start (seconds)<input name="start" type="number" step="any" min="0" defaultValue={clip.start} onChange={(event) => setStart(event.currentTarget.valueAsNumber)} required /></label>
        <label>End (seconds)<input name="end" type="number" step="any" min="0" defaultValue={clip.end} onChange={(event) => setEnd(event.currentTarget.valueAsNumber)} required /></label>
      </div>

      {onSaveDetails && <div className="sub">
        {estimate !== null && <p>Estimated remake: {estimate} sec</p>}
        <p>{balanceError ? "Couldn’t load your remaining time." : remaining === null ? "Unlimited processing"
          : remaining === undefined ? "Checking today’s balance…" : `${processingTime(remaining)} remaining today`}</p>
      </div>}
    </fieldset>
  );
}

function PostStatuses({ posts }: { posts: NonNullable<LocalClip["posts"]>[string][] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {posts.filter(({ status }) => status !== "cancelled").map((post, index) => {
        const label = post.status === "scheduled" && post.due_at ? new Date(post.due_at * 1000)
          .toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })
          : post.status === "inbox" ? "finish in TikTok" : post.status;
        const text = `${post.account_name} · ${label}`;
        const url = /^https?:\/\//i.test(post.url || "") ? post.url : undefined;
        const style = `status ${post.status === "posted" ? "status--ready" : post.status === "failed" ? "status--failed" : "status--processing"}`;
        return url ? <a key={index} className={style} href={url} target="_blank" rel="noopener noreferrer">{text}</a>
          : <span key={index} className={style} title={post.error}>{text}</span>;
      })}
    </div>
  );
}

/**
 * What the layout control offers when the options request failed.
 *
 * These are `render.LAYOUTS`, copied by hand because the browser cannot import Python. Keeping the ids identical
 * matters: a fallback offering a layout the engine cannot draw would be a choice that produces a broken export rather
 * than none. (The caption styles that used to live here are gone with the control: `QuickLayout` reads its own table
 * from `caption-style.ts`, which is checked against the engine.)
 */
const FALLBACK_LAYOUTS: Record<string, string> = {
  blur: "Full frame + blurred fill",
  zoom: "Zoomed in + blurred fill",
  crop: "Fill the screen (centre crop)",
  gameplay: "Gameplay + facecam with placement options",
};
