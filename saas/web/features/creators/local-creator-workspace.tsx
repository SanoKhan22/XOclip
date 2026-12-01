"use client";

import { ExternalLink } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { CreatorAvatar, creatorStatus, useLocalCreators } from "./local-creators";

type Video = { id: string; creator?: string };
const tabs = [["clips", "Clips"], ["setup", "Setup"], ["activity", "Activity"]] as const;

export function LocalCreatorWorkspace() {
  const params = useSearchParams();
  const id = params.get("id");
  const section = tabs.find(([key]) => params.get("tab") === key)?.[0] ?? "clips";
  const { creators, failed, reload } = useLocalCreators();
  const creator = creators?.find((item) => item.id === id);
  const [videos, setVideos] = useState<Video[]>([]);

  useEffect(() => {
    if (!creator) return;
    const controller = new AbortController();
    fetch("/api/jobs", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (response.ok && !controller.signal.aborted) setVideos(await response.json());
    }).catch(() => { /* Keep creator navigation available if job counts fail. */ });
    return () => controller.abort();
  }, [creator]);

  if (!creator) {
    if (failed) return <section className="settings-panel"><h1>Couldn’t load the creator workspace</h1>
      <Button type="button" className="mt-3" onClick={reload}>Try again</Button></section>;
    if (!creators) return <p role="status">Loading creator…</p>;
    return <section className="settings-panel"><h1>Creator not found</h1><p>Choose an existing workspace from the sidebar.</p></section>;
  }

  const base = `http://127.0.0.1:8768/app/creators/${encodeURIComponent(creator.id)}`;
  const count = videos.filter((video) => video.creator === creator.id).length;
  return (
    <section className="creator-workspace">
      <div className="creator-workspace-header">
        <CreatorAvatar creator={creator} />
        <div><h1>{creator.name}</h1><p>{creatorStatus(creator)}</p></div>
      </div>
      <nav className="creator-workspace-tabs" aria-label="Creator sections">
        {tabs.map(([tab, title]) => {
          const total = tab === "clips" ? count : tab === "activity" ? creator.log?.length ?? 0 : 0;
          return <a key={tab} href={tab === "clips" ? base : `${base}/${tab}`}>{title}{total ? ` (${total > 99 ? "99+" : total})` : ""}</a>;
        })}
      </nav>
      <div className="settings-panel">
        <h2>{tabs.find(([tab]) => tab === section)?.[1]}</h2>
        <p>Continue in the built-in creator workspace for this section.</p>
        <a className={buttonClass("secondary", "mt-3")} href={section === "clips" ? base : `${base}/${section}`}>
          Open creator {section} <ExternalLink size={15} aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}
