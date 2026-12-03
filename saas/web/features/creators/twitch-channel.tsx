"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { request } from "@/features/staging/staging-client";
import { useLocalCreators } from "./local-creators";

type Channel = { id: string; login: string };

export function TwitchChannelSetup({ creatorId, linked }: { creatorId: string; linked?: Channel | null }) {
  const { endpoint, token, reload } = useLocalCreators();
  const [channel, setChannel] = useState(linked);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function save(remove: boolean) {
    if (!endpoint || !token || pending) return;
    setPending(true);
    setError("");
    try {
      const updated = await request<{ twitch_channel: Channel | null }>(
        `${endpoint}/creators/${encodeURIComponent(creatorId)}/twitch-channel`, token,
        remove ? { method: "DELETE" } : { method: "PUT", body: JSON.stringify({ channel: input.trim() }) },
      );
      setChannel(updated.twitch_channel);
      setInput("");
      reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not update the Twitch channel.");
    } finally {
      setPending(false);
    }
  }

  return <section className="home-card space-y-3">
    <h2>Twitch channel</h2>
    <p className="settings-help">Link a channel to preview its recorded videos in Creator Clips.</p>
    {channel ? (
      <div className="flex flex-wrap items-center gap-3">
        <p role="status">Connected to @{channel.login}</p>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => void save(true)}>Remove channel</Button>
      </div>
    ) : (
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); void save(false); }}>
        <label>Twitch channel name or link
          <input value={input} onChange={(event) => setInput(event.target.value)} maxLength={200} disabled={pending} />
        </label>
        <Button type="submit" disabled={pending || !input.trim()}>{pending ? "Connecting…" : "Connect channel"}</Button>
      </form>
    )}
    {error && <p role="alert">{error}</p>}
  </section>;
}
