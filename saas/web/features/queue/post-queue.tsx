"use client";

import { Pause, Play, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";

// The post queue from `drawOverview` in web/dashboard.js. A post is scheduled, posting, posted, failed, or sitting
// in a TikTok inbox waiting for a hand post.
export type Post = {
  id: string;
  status: "scheduled" | "posting" | "posted" | "failed" | "inbox" | string;
  title: string;
  creator_name?: string;
  account_name: string;
  due_at: number;
  posted_at?: number;
  url?: string;
  error?: string;
  views?: number | null;
  reach?: number | null;
  comments?: number | null;
};

// The built-in's status pill, with its wording and its explanation of the inbox state.
export function postStatus(post: Post) {
  switch (post.status) {
    case "posted": return { label: "Posted", tone: "ok" as const };
    case "failed": return { label: "Failed", tone: "bad" as const };
    case "inbox": return { label: "In your TikTok inbox", tone: "warn" as const };
    case "posting": return { label: "Posting now", tone: "warn" as const };
    default: return { label: clock(post.due_at), tone: "warn" as const };
  }
}

function clock(at: number) {
  if (!at) return "Soon";
  const when = new Date(at * 1000);
  const today = new Date();
  const sameDay = when.toDateString() === today.toDateString();
  return sameDay
    ? when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : when.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

const inboxNote = "The clip is in your TikTok inbox. Open TikTok, tap the notification, post it from there, and paste the caption from Copy post text.";

export function PostQueue({ posts, paused, busy, onPause, onCancel, onRetry }: {
  posts: Post[];
  paused: boolean;
  busy: boolean;
  onPause: (next: boolean) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  return (
    <section className="home-card" aria-label="Post queue">
      <div className="card-head">
        <div>
          <h2>Post queue</h2>
          <p className="sub">
            {paused
              ? "Paused. Recording and clipping carry on; nothing is posted."
              : "Queued clips go out at their scheduled time."}
          </p>
        </div>
        <Button type="button" variant={paused ? "primary" : "secondary"} disabled={busy} onClick={() => onPause(!paused)}>
          {paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
          {paused ? "Resume posting" : "Pause all posting"}
        </Button>
      </div>

      {posts.length ? (
        <div className="queue-scroll">
          <table className="queue-table">
            <thead>
              <tr><th>When</th><th>Clip</th><th>Creator</th><th>Account</th><th className="num">Views</th><th className="num">Reach</th><th className="num">Comments</th><th /></tr>
            </thead>
            <tbody>
              {posts.map((post) => {
                const status = postStatus(post);
                return (
                  <tr key={post.id}>
                    <td data-label="Status">
                      <span className={`pill ${status.tone}`} title={post.status === "inbox" ? inboxNote : undefined}>
                        {status.label}
                      </span>
                    </td>
                    <td data-label="Clip" className="queue-clip">
                      {post.url
                        ? <a className="lnk" href={post.url} target="_blank" rel="noopener noreferrer">{post.title}</a>
                        : post.title}
                      {post.error && <div className="queue-error">{post.error}</div>}
                    </td>
                    <td data-label="Creator">{post.creator_name || "None"}</td>
                    <td data-label="Account">{post.account_name}</td>
                    <td data-label="Views" className="num">{post.views ?? "–"}</td>
                    <td data-label="Reach" className="num">{post.reach ?? "–"}</td>
                    <td data-label="Comments" className="num">{post.comments ?? "–"}</td>
                    <td className="queue-act">
                      {post.status === "scheduled" && (
                        <Button type="button" variant="secondary" className="px-2" disabled={busy}
                          onClick={() => onCancel(post.id)}>
                          <X size={14} aria-hidden="true" /> Cancel
                        </Button>
                      )}
                      {post.status === "failed" && (
                        <Button type="button" variant="secondary" className="px-2" disabled={busy}
                          onClick={() => onRetry(post.id)}>
                          <RotateCcw size={14} aria-hidden="true" /> Retry
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <p className="help">Nothing queued or posted yet.</p>}

    </section>
  );
}
