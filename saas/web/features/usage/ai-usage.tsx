"use client";

import { Activity, AlertTriangle, Receipt, Scissors, Zap } from "lucide-react";

// `fmtK` in web/dashboard.js: one decimal for thousands and millions, and no trailing ".0".
export function fmtK(value: number | undefined) {
  const n = Number(value) || 0;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

export type Usage = {
  ready: boolean;
  provider?: string;
  model?: string;
  today_calls?: number;
  today_tokens?: number;
  calls_total?: number;
  tokens_total?: number;
  daily?: { day: string; tokens: number; calls: number }[];
  by_purpose?: [string, number, number][];
  by_creator?: [string, number, number][];
  recent?: { t: number; tokens: number; purpose: string; where?: string; creator_name?: string }[];
};

export function AiUsage({ usage, isAdmin }: { usage: Usage; isAdmin?: boolean }) {
  const daily = usage.daily ?? [];
  const recent = usage.recent ?? [];
  return (
    <>
      {!usage.ready && (
        <div className="note" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{isAdmin
            ? "No AI key is set, so clips are picked by loudness only. Add your key under Settings, AI."
            : "The AI isn't set up on this server yet, so clips are picked by loudness."}</span>
        </div>
      )}

      <div className="usage-tiles">
        <UsageTile icon={<Zap size={17} aria-hidden="true" />} value={usage.ready ? usage.provider || "Ready" : "Not set up"}
          label={usage.ready && usage.model ? usage.model : "AI service"} />
        <UsageTile icon={<Activity size={17} aria-hidden="true" />} value={(usage.today_calls ?? 0).toLocaleString()} label="AI calls today" />
        <UsageTile icon={<Activity size={17} aria-hidden="true" />} value={fmtK(usage.today_tokens)} label="Tokens today" />
        <UsageTile icon={<Scissors size={17} aria-hidden="true" />} value={(usage.calls_total ?? 0).toLocaleString()} label="AI calls in total" />
        <UsageTile icon={<Receipt size={17} aria-hidden="true" />} value={fmtK(usage.tokens_total)} label="Tokens in total" />
      </div>

      <section className="home-card" aria-label="Tokens per day">
        <div className="card-head">
          <div><h2>Tokens per day</h2><p className="sub">Last 30 days. Your AI provider bills you for these directly.</p></div>
        </div>
        {daily.length ? <TokenChart daily={daily} /> : <p className="help">No AI used in the last 30 days.</p>}
      </section>

      <div className="usage-split">
        <section className="home-card" aria-label="What it was used for">
          <div className="card-head"><div><h2>What it was used for</h2><p className="sub">By kind of AI work, all time</p></div></div>
          <Bars rows={usage.by_purpose ?? []} />
        </section>
        <section className="home-card" aria-label="By creator">
          <div className="card-head"><div><h2>By creator</h2><p className="sub">All time</p></div></div>
          <Bars rows={usage.by_creator ?? []} />
        </section>
      </div>

      <section className="home-card" aria-label="Recent AI activity">
        <div className="card-head">
          <div><h2>Recent AI activity</h2><p className="sub">The latest {recent.length} AI calls</p></div>
        </div>
        {recent.length ? (
          <div className="queue-scroll">
            <table className="queue-table">
              <thead><tr><th>When</th><th>What</th><th>Creator</th><th>Video</th><th className="num">Tokens</th></tr></thead>
              <tbody>
                {recent.map((call) => (
                  <tr key={`${call.t}-${call.purpose}`}>
                    <td data-label="When" className="sub">{when(call.t)}</td>
                    <td data-label="What">{call.purpose}</td>
                    <td data-label="Creator">{call.creator_name || "None"}</td>
                    <td data-label="Video" className="sub">{call.where || ""}</td>
                    <td data-label="Tokens" className="num">{(call.tokens || 0).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="help">No AI calls yet.</p>}
      </section>
    </>
  );
}

export function UsageTile({ icon, value, label }: { icon: React.ReactNode; value: string; label: string }) {
  return <div className="usage-tile" role="group" aria-label={label}><i>{icon}</i><b>{value}</b><span>{label}</span></div>;
}

// `tokenChart` in web/dashboard.js: a bar per day, four grid lines, and a label every fifth day.
function TokenChart({ daily }: { daily: { day: string; tokens: number; calls: number }[] }) {
  const W = 1000, H = 220, pl = 64, pb = 26, pt = 10;
  const chart = H - pt - pb;
  const n = daily.length;
  const peak = Math.max(...daily.map((day) => day.tokens), 1);
  const top = peak * 1.15;
  const column = (W - pl) / n;
  const width = Math.min(14, column - 6);
  const y = (value: number) => pt + chart * (1 - value / top);
  const allZero = daily.every((day) => day.tokens === 0);

  if (allZero) return <p className="help">No AI used in the last 30 days.</p>;

  return (
    <div className="usage-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Tokens used each day for the last 30 days">
        {[0, 1, 2, 3].map((step) => {
          const value = (top * step) / 3;
          return (
            <g key={step}>
              <line className="gl" x1={pl} x2={W} y1={y(value)} y2={y(value)} />
              <text x={pl - 8} y={y(value) + 4} textAnchor="end">{fmtK(Math.round(value))}</text>
            </g>
          );
        })}
        {daily.map((day, index) => {
          const centre = pl + index * column + column / 2;
          const label = new Date(`${day.day}T12:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
          return (
            <g key={day.day}>
              <title>{`${label}: ${day.tokens.toLocaleString()} tokens in ${day.calls} call${day.calls === 1 ? "" : "s"}`}</title>
              <rect className="b1" x={centre - width / 2} y={y(day.tokens)} width={width}
                height={Math.max(0, (chart * day.tokens) / top)} rx={3} />
              {(n - 1 - index) % 5 === 0 && (
                <text x={centre} y={H - 6} textAnchor="middle">{index === n - 1 ? "Today" : label}</text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// `hbars`: a bar per row, a floor of 2% so a small value still shows.
function Bars({ rows }: { rows: [string, number, number][] }) {
  if (!rows.length) return <p className="help">Nothing yet.</p>;
  const total = rows.reduce((sum, row) => sum + row[1], 0) || 1;
  return (
    <div className="hbar">
      {rows.map(([name, tokens, calls]) => (
        <div className="hbar-row" key={name}>
          <div className="top">
            <span>{name}</span>
            <span>{fmtK(tokens)} tokens · {calls} call{calls === 1 ? "" : "s"}</span>
          </div>
          <div className="track"><i style={{ width: `${Math.max(2, (tokens / total) * 100)}%` }} /></div>
        </div>
      ))}
    </div>
  );
}

// `when` in the built-in page: a relative time for anything recent.
function when(at: number) {
  if (!at) return "";
  const seconds = Math.max(0, Date.now() / 1000 - at);
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
