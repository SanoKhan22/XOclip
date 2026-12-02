"use client";

import { useHostedSession } from "@/features/staging/hosted-session";

export default function StagingPage() {
  const hosted = process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1";
  const account = useHostedSession(hosted, "/");

  if (!hosted) return (
    <main className="mx-auto max-w-2xl space-y-3 px-5 py-12">
      <h1 className="text-xl font-semibold">This page runs on the cloud staging site only.</h1>
      <p>Signing in, private R2 uploads and Modal clip generation need the hosted API.</p>
      <a className="underline" href="/">Return to the local dashboard</a>
    </main>
  );

  return account.ready || account.error
    ? <p><a className="underline" href="/">Return to Home</a></p>
    : <p role="status">Finishing sign-in…</p>;
}
