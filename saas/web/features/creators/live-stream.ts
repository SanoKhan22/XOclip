// Live stream helpers, ported from `playerSrc`, `liveOn`, `since` and `spark` in web/dashboard.js.

export type LiveProfile = {
  channel: string;
  name?: string;
  followers?: string;
  live?: boolean;
  viewers?: number | null;
  title?: string;
  started?: number | null;
  embed?: string;
  pic?: string;
  at?: number;
};

export type LiveCreator = {
  channels?: Record<string, string>;
  profiles?: Record<string, LiveProfile>;
  channel?: string;
};

// The channels that are live right now, with the one chosen for recording first. Same ordering as `liveOn`:
// the creator's own recording source leads, then whatever else is on air.
export function liveStreams(creator: LiveCreator): [string, LiveProfile][] {
  const channels = creator.channels ?? {};
  return Object.entries(creator.profiles ?? {})
    .filter(([platform, profile]) => profile.live && channels[platform] === profile.channel)
    .sort(([, left], [, right]) => right.channel === creator.channel ? 1 : left.channel === creator.channel ? -1 : 0);
}

// Twitch, YouTube and Kick each need their own embed address. The `embed` field is what the platform's own
// player wants: a channel login, a video id or a Kick slug, not the channel's web address.
export function playerSrc(platform: string, embed: string, hostname: string) {
  if (!embed) return "";
  if (platform === "twitch") return `https://player.twitch.tv/?channel=${encodeURIComponent(embed)}&parent=${encodeURIComponent(hostname)}&muted=true&autoplay=true`;
  if (platform === "youtube") return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(embed)}?autoplay=1&mute=1&playsinline=1`;
  if (platform === "kick") return `https://player.kick.com/${encodeURIComponent(embed)}?muted=true&autoplay=true`;
  return "";
}

// Twitch refuses to embed on a bare IP address. The built-in page explains this instead of showing a dead frame.
export function isNumericHost(hostname: string) {
  return /^[\d.]+$|^\[/.test(hostname);
}

// `since` in the built-in page: how long the stream has been live, in minutes or hours and minutes.
export function liveFor(started: number, now = Date.now() / 1000) {
  const minutes = Math.max(0, Math.round((now - started) / 60));
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
}

// `fmt` in the built-in page: a duration as m:ss, or h:mm:ss past an hour.
export function recordedFor(seconds: number) {
  const total = Math.round(Math.max(0, seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

// `spark` in the built-in page. Each bar is one sample, scaled into the given range. Loudness arrives in dBFS,
// so the floor is -55 and the ceiling -8: silence is a short bar, a shout nearly fills it.
export function sparkHeights(values: number[], low: number, high: number) {
  const span = high - low || 1;
  return values.map((value) => Math.max(4, Math.min(100, ((value - low) / span) * 100)));
}

// `EVERY` in the built-in page: the AI interval choices and their labels.
export const everyOptions = [[1, "1 min"], [2, "2 min"], [3, "3 min"], [5, "5 min"], [10, "10 min"]] as const;
