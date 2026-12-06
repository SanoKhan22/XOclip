export type LinkPreview = { title: string; uploader?: string; thumb?: string; duration?: number; is_live?: boolean };

const serviceLink = /^https?:\/\/([\w-]+\.)*(youtube\.com|youtu\.be|twitch\.tv|kick\.com)\//i;
const channelLink = /^(https?:\/\/)?(www\.)?(twitch\.tv|kick\.com)\/[A-Za-z0-9_]+\/?$|youtube\.com\/(@[^/]+|channel\/[^/]+)\/?(live|videos|streams)?\/?$/i;
const fullLink = /[?&]v=[\w-]{11}\b|youtu\.be\/[\w-]{11}\b|\/(shorts|live|embed)\/[\w-]{11}\b|twitch\.tv\/videos\/\d{6,}|clips\.twitch\.tv\/\w|twitch\.tv\/\w+\/clip\/\w|kick\.com\/[\w-]+\/(videos?|clips?)\/[\w-]{6,}/i;

export function issueForLink(url: string) {
  if (channelLink.test(url)) return "That’s a channel. Add it as a creator to record its live streams.";
  if (!serviceLink.test(url)) return "Paste a full link to a YouTube, Twitch or Kick video.";
}

export function linkDelay(url: string) {
  return fullLink.test(url) ? 0 : 900;
}

export async function previewLink(url: string): Promise<LinkPreview> {
  const path = "/api/preview?url=" + encodeURIComponent(url);
  let response: Response;
  try {
    response = await fetch(path, { cache: "no-store" });
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 800));
    response = await fetch(path, { cache: "no-store" }).catch(() => {
      throw new Error("Couldn’t reach XOclip to check that link. Check your connection and paste it again.");
    });
  }
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    // Keep the sentence as the message, and attach the typed code so the caller can pick a remedy
    // without matching prose (Goals.md G1.1).
    const error = new Error(typeof result?.detail === "string" ? result.detail : "Couldn’t open that video.");
    if (typeof result?.reason === "string") (error as Error & { reason?: string }).reason = result.reason;
    throw error;
  }
  return result;
}
