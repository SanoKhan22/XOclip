"use client";

import { useEffect, useState } from "react";
import { Clock, Film, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HostedSignIn } from "@/features/staging/hosted-dashboard";
import { processingTime, useHostedSession, useProcessingUsage } from "@/features/staging/hosted-session";
import { AiUsage, UsageTile, type Usage } from "./ai-usage";

type Status = { user?: { is_admin: boolean } | null };

// The AI usage page: what the AI cost today and over time, and what it was used for.
export function DashboardUsage({ hosted = false }: { hosted?: boolean }) {
  const account = useHostedSession(hosted, "/usage/");
  const balance = useProcessingUsage(account.token, account.user);
  const [usage, setUsage] = useState<Usage>();
  const [isAdmin, setIsAdmin] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (hosted) return;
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
  }, [hosted]);

  const studio = "http://127.0.0.1:8768/app";
  return (
    <section className="page-shell">
      <div className="video-library-header">
        <div><h1>{hosted ? "Processing usage" : "AI usage"}</h1>
          <p className="sub">{hosted ? "Your recorded video allowance." : "What your AI service has done for you."}</p></div>
        {!hosted && <a className="back-link" href={studio}>Open full library</a>}
      </div>
      {hosted && !account.user && <HostedSignIn account={account} />}
      {hosted && account.user && (
        <section className="home-card space-y-4">
          {balance.usage ? (
            <div className="usage-tiles">
              <UsageTile icon={<Film size={17} aria-hidden="true" />} label="Used today" value={processingTime(balance.usage.used_seconds)} />
              <UsageTile icon={<Timer size={17} aria-hidden="true" />} label="Remaining today"
                value={balance.usage.remaining_seconds === null ? "Unlimited" : processingTime(balance.usage.remaining_seconds)} />
              <UsageTile icon={<Clock size={17} aria-hidden="true" />} label="Daily allowance"
                value={balance.usage.limit_seconds === null ? "Unlimited" : processingTime(balance.usage.limit_seconds)} />
            </div>
          ) : !balance.error && <p role="status">Loading your processing usage…</p>}
          {balance.error && <p role="alert">{balance.error}</p>}
          <p className="sub">Resets at midnight UTC.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={balance.refresh}>Refresh usage</Button>
            <Button type="button" variant="secondary" onClick={() => void account.signOut()}>Sign out</Button>
          </div>
          {account.error && <p role="alert">{account.error}</p>}
        </section>
      )}
      {!hosted && failed && <p role="alert">Couldn’t load your AI usage.</p>}
      {!hosted && !usage && !failed && <p role="status">Loading your AI usage…</p>}
      {!hosted && usage && <AiUsage usage={usage} isAdmin={isAdmin} />}
    </section>
  );
}
