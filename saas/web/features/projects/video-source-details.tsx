"use client";

import { Film } from "lucide-react";
import { useState } from "react";
import { formatTime } from "./local-project";

export function VideoSourceDetails({ title, details, thumbnail, duration, placeholder = false }: {
  title: string;
  details: string;
  thumbnail?: string | null;
  duration?: number;
  placeholder?: boolean;
}) {
  const [unavailable, setUnavailable] = useState<string>();
  return <>
    <div className="upload-preview">
      {thumbnail && thumbnail !== unavailable
        ? <img src={thumbnail} alt="" referrerPolicy="no-referrer" onError={() => setUnavailable(thumbnail)} />
        : placeholder && <Film aria-hidden="true" size={16} className="absolute left-2 top-1.5" />}
      {duration ? <span>{formatTime(duration)}</span> : null}
    </div>
    <div className="min-w-0 flex-1">
      <strong>{title}</strong>
      <p>{details}</p>
    </div>
  </>;
}
