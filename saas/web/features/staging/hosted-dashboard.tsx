"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { LocalCreatorsProvider, useLocalCreators } from "@/features/creators/local-creators";
import { TwitchVODPreview } from "@/features/projects/twitch-vod-preview";
import { HomeVodPreview } from "@/features/projects/home-vod-preview";
import { LinkComposer } from "@/features/projects/local-library";
import { HostedIntake } from "@/features/projects/hosted-intake";
import type { ComposerScope } from "@/features/projects/local-composer-draft";
import type { LocalJob } from "@/features/projects/local-project";
import { dashboardJob, useHostedLibrary } from "./hosted-library";
import { processingTime, useHostedSession, useProcessingUsage, type HostedSession } from "./hosted-session";
import { startHostedJob, uploadHostedFile } from "./staging-client";

// What the composer shows when the server has not answered yet. These are the client's own presentation
// presets plus conservative defaults; the moment the bootstrap snapshot arrives its served limits replace the
// numeric fields, so a raised server minimum cannot leave the dashboard accepting sources the server rejects.
const fallbackLimits = {
  max_upload_mb: 512, upload_part_mb: 16, max_batch: 1, min_source_seconds: 45,
  styles: { bounce: "Bounce", hype: "Hype", clean: "Clean" },
  layouts: { blur: "Blurred fill", zoom: "Zoom", crop: "Centre crop", gameplay: "Gameplay + facecam" },
};

export function useHostedDashboard(enabled: boolean, returnPath: string, loadRecent = true, creatorId?: string, initialJob?: string | null) {
  const account = useHostedSession(enabled, returnPath);
  const library = useHostedLibrary(account.token, account.user, loadRecent, creatorId, initialJob);
  const balance = useProcessingUsage(loadRecent ? account.token : "", account.user);
  return { ...account, ...library, limits: library.limits, libraryError: library.error, error: account.error, balance };
}

export function HostedSignIn({ account }: { account: HostedSession }) {
  return (
    <>
      {account.error && <p role="alert">{account.error}</p>}
      <Button type="button" disabled={!account.ready} onClick={() => void account.signIn()}>Sign in with Google</Button>
    </>
  );
}

export function HostedComposer({ data, scope, onQueued, lockedCreator, onFileDrop }: {
  data: ReturnType<typeof useHostedDashboard>;
  scope: ComposerScope;
  onFileDrop?: () => void;
  lockedCreator?: string;
  onQueued?: (job: LocalJob) => void;
}) {
  const { creators } = useLocalCreators();
  const linked = creators?.find(creator => creator.id === lockedCreator)?.twitchChannel;
  if (!data.user) {
    // Roadmap 03a: a visitor with no account can paste a public Twitch recording on Home and see its card. This is the
    // only composer surface that works signed out, so every other scope still has nothing to show.
    if (scope !== "home") return null;
    return <section aria-label="Make clips from a recording">
      <p className="settings-note">Paste a public Twitch recording to see it. Sign in to make clips.</p>
      <HomeVodPreview onChange={() => {}} />
    </section>;
  }
  if (!data.library) return data.libraryError ? (
    <div role="alert">{data.libraryError} <Button onClick={data.retry}>Try again</Button></div>
  ) : <p role="status">Loading clip composer…</p>;

  const served = data.limits;
  const limits = {
    ...fallbackLimits,
    ...(served ? {
      upload_part_mb: served.upload_part_mb,
      min_source_seconds: served.min_source_seconds,
    } : {}),
  };
  const usage = data.balance.usage;
  // The intake resolves a link; the composer's single Make clips starts it. The handle is lifted so the one
  // button can drive both, instead of the intake drawing a second button of its own.
  const [intake, setIntake] = useState<{ ready: boolean; start: () => Promise<string | null> } | null>(null);
  const blocked = !data.library.exempt && data.library.rows.some(({ status }) => status === "queued" || status === "running");
  const composer = (
    <LinkComposer scope={scope} lockedCreator={lockedCreator} onFileDrop={onFileDrop}
      hostedIntake={intake}
      hostedLinkPreview={lockedCreator && linked ? <TwitchVODPreview key={`${lockedCreator}:${linked.id}:${data.user}`}
        endpoint={data.endpoint} token={data.token} creatorId={lockedCreator}
        onQueued={(job) => { void data.add(job as never, "Twitch recording"); }} /> : (!linked ? <HostedIntake
        endpoint={data.endpoint} token={data.token} workspaceId={data.workspaceId ?? ""}
        onState={setIntake} clipLabel="Clip" clipDisabled={blocked} /> : undefined)}
      actionRow
      limits={limits} blocked={blocked} onQueued={onQueued} hostedUpload={{
      account: data.user,
      async submitSource(sourceId, creator, options) {
        const job = await startHostedJob(data.endpoint, data.token, sourceId, creator, options);
        await data.add(job, "Twitch recording");
        data.balance.refresh();
        return dashboardJob(job, "Twitch recording");
      },
      async submit(file, progress, creator, options) {
        try {
          // Pass the resolved options straight through: naming the keys here meant any option added to Options -
          // the clip range in particular - was silently dropped before it reached the job.
          const { range_start, range_end, ...rest } = options as Record<string, unknown>;
          const job = await uploadHostedFile(data.endpoint, data.token, file, progress, creator, {
            ...rest,
            ...(range_start != null && range_end != null ? { range_start, range_end } : {}),
          });
          await data.add(job, file.name);
          return dashboardJob(job, file.name);
        } finally {
          data.balance.refresh();
        }
      },
    }} />
  );
  return (
    <>
      {lockedCreator ? composer : (
        <LocalCreatorsProvider hosted connection={{ endpoint: data.endpoint, token: data.token }}>
          {composer}
        </LocalCreatorsProvider>
      )}
      {usage && <p className="text-sm" aria-live="polite">
        {usage.remaining_seconds === null ? "Admin access. " : <strong>{processingTime(usage.remaining_seconds)} remaining today. </strong>}
        {processingTime(usage.used_seconds)} used. Resets at midnight UTC.
      </p>}
      {blocked && <p className="text-sm">Wait for your current video to finish before adding another.</p>}
    </>
  );
}
