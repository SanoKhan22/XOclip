// The three sites XOclip can record from, with the marks and the sign-in hints the built-in Setup shows.
// Ported from `PLAT` in web/dashboard.js so a channel row looks the same in both apps.
export type Platform = "youtube" | "twitch" | "kick";

export const platforms: Record<Platform, { name: string; hint: string; color: string; ink: string; mark: string }> = {
  youtube: {
    name: "YouTube",
    hint: "https://www.youtube.com/@name",
    color: "#FF0000",
    ink: "#fff",
    mark: '<path fill="currentColor" d="M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.5 3.55 12 3.55 12 3.55s-7.5 0-9.38.5A3.02 3.02 0 0 0 .5 6.19C0 8.07 0 12 0 12s0 3.93.5 5.81a3.02 3.02 0 0 0 2.12 2.14c1.88.5 9.38.5 9.38.5s7.5 0 9.38-.5a3.02 3.02 0 0 0 2.12-2.14C24 15.93 24 12 24 12s0-3.93-.5-5.81zM9.55 15.57V8.43L15.82 12l-6.27 3.57z"/>',
  },
  twitch: {
    name: "Twitch",
    hint: "https://www.twitch.tv/name",
    color: "#9146FF",
    ink: "#fff",
    mark: '<path fill="currentColor" d="M11.57 4.71h1.72v5.15h-1.72zm4.72 0H18v5.15h-1.71zM6 0 1.71 4.29v15.42h5.15V24l4.28-4.29h3.43L22.29 12V0zm14.57 11.14-3.43 3.43h-3.43l-3 3v-3H6.86V1.71h13.71z"/>',
  },
  kick: {
    name: "Kick",
    hint: "https://kick.com/name",
    color: "#0B0E0F",
    ink: "#53FC18",
    mark: '<path fill="currentColor" d="M1.5 1.5h7v6h2.5V5h2.5V2.5H16v-1h6.5v7H20V11h-2.5v2H20v2.5h2.5v7H16v-1h-2.5V19H11v-2.5H8.5v6h-7z"/>',
  },
};

export const platformKeys = Object.keys(platforms) as Platform[];

// Which site a channel link belongs to. Same rule as `platform_key()` in studio/creators.py.
export function platformOf(url: string): Platform | "" {
  let host = "";
  try { host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase(); }
  catch { return ""; }
  if (host.includes("youtube") || host === "youtu.be") return "youtube";
  if (host.includes("twitch")) return "twitch";
  if (host.includes("kick")) return "kick";
  return "";
}

// `fmtK` in the built-in dashboard: 1234 reads as 1.2K, 2000000 as 2M.
export function compact(value: number) {
  const n = Number(value) || 0;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

// `when` in the built-in dashboard: "Dec 1, 04:12 PM" in the reader's own locale and time zone.
export function when(seconds: number) {
  return new Date(seconds * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// `costHint` in the built-in dashboard. Each periodic check is one call for the words judge and one for the
// reaction judge, so a live hour costs about `round(60 / every * 2)` calls. Three minutes gives about 40.
export function costHint(every: number) {
  const minutes = Number(every) || 3;
  return `About ${Math.round(60 / minutes * 2)} AI calls per live hour at most. Each check covers everything since the last one, so slower checks don't miss moments; they find them later.`;
}
