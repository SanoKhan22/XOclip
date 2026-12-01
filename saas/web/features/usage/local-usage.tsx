"use client";

import { useEffect, useState } from "react";
import { AiUsage, type Usage } from "./ai-usage";

type Status = { user?: { is_admin: boolean } | null };

// The AI usage page: what the AI cost today and over time, and what it was used for.
export function LocalUsage() {
  const [usage, setUsage] = useState<Usage>();
  const [isAdmin, setIsAdmin] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetch("/api/usage", { cache: "no-store", signal: controller.signal }).then((response) => {
        if (!response.ok) throw new Error("usage");
        return response.json() as Promise<Usage>;
      }),
      fetch("/api/status", { cache: "no-store", signal: controller.signal })
        .then((response) => (response.ok ? response.json() as Promise<Status> : null))
        .catch(() => null),
    ]).then(([figure, status]) => {
      if (controller.signal.aborted) return;
      setUsage(figure);
      setIsAdmin(Boolean(status?.user?.is_admin));
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  const studio = "http://127.0.0.1:8768/app";
  return (
    <main className="page-shell">
      <div className="video-library-header">
        <div><h1>AI usage</h1><p className="sub">What your AI service has done for you.</p></div>
        <a className="back-link" href={studio}>Open full library</a>
      </div>
      {failed && <p role="alert">Couldn’t load your AI usage.</p>}
      {!usage && !failed && <p role="status">Loading your AI usage…</p>}
      {usage && <AiUsage usage={usage} isAdmin={isAdmin} />}
    </main>
  );
}
