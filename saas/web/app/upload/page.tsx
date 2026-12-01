"use client";

import { ArrowLeft, Upload } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export default function UploadPage() {
  const input = useRef<HTMLInputElement>(null);
  const [filename, setFilename] = useState("");
  const [error, setError] = useState("");

  function selectFile(file?: File) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".mp4") || file.size === 0 || file.size > 512 * 1024 * 1024) {
      setFilename("");
      setError("Choose an MP4 file up to 512 MiB.");
      return;
    }
    setFilename(file.name);
    setError("");
  }

  return (
    <>
      <Link className="back-link" href="/"><ArrowLeft size={16} aria-hidden="true" /> Back to Projects</Link>
      <div className="page-heading">
        <h1>Upload video</h1>
        <p>Choose a video to turn into captioned clips.</p>
      </div>
      <section
        className="empty upload-area"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          selectFile(event.dataTransfer.files[0]);
        }}
      >
        <Upload size={28} aria-hidden="true" />
        <h2>Drop a video here</h2>
        <p id="file-rules">MP4, up to 512 MiB. Your video needs an audio track.</p>
        <input
          aria-label="Choose MP4"
          hidden
          ref={input}
          type="file"
          accept="video/mp4,.mp4"
          onChange={(event) => {
            selectFile(event.currentTarget.files?.[0]);
            event.currentTarget.value = "";
          }}
        />
        <Button aria-describedby="file-rules" onClick={() => input.current?.click()} type="button">
          {filename ? "Choose a different MP4" : "Choose MP4"}
        </Button>
        {error && <p className="form-error" role="alert">{error}</p>}
        {filename && <div className="selected-file" role="status"><strong>{filename}</strong><p>File selected for this preview.</p></div>}
      </section>
    </>
  );
}
