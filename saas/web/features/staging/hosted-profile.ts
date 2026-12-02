"use client";

import { useEffect, useState } from "react";
import type { LocalUser } from "@/features/settings/local-account-settings";
import { request } from "./staging-client";

export function useHostedProfile(token: string, user?: string) {
  const [record, setRecord] = useState<{ id: string; profile: LocalUser }>();
  const [failure, setFailure] = useState<{ id: string; text: string }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token || !user) return;
    const controller = new AbortController();
    const init = { signal: controller.signal };
    request<{ id: string; email: string | null }>("/v1/me/profile", token, init).then((profile) => {
      if (controller.signal.aborted) return;
      if (profile.id !== user || !profile.email) throw new Error("Couldn’t verify this profile.");
      setRecord({ id: user, profile: {
        email: profile.email, name: profile.email.split("@")[0], google: true, has_password: false,
        verified: true, is_admin: false,
      } });
      setFailure(undefined);
    }).catch((error) => {
      if (!controller.signal.aborted) setFailure({ id: user, text: error.message });
    });
    return () => controller.abort();
  }, [token, user, attempt]);

  return {
    profile: record?.id === user ? record?.profile : undefined,
    error: failure?.id === user ? failure?.text : undefined,
    retry: () => { setFailure(undefined); setAttempt((value) => value + 1); },
  };
}
