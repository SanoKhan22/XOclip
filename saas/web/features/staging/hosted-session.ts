"use client";

import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { request, type ProcessingUsage } from "./staging-client";

const returnKey = "xoclip-hosted-home-return";
const returnPaths = new Set(["/", "/videos/", "/settings/profile/", "/usage/"]);

export function useHostedSession(enabled: boolean, returnPath: string) {
  const [client, setClient] = useState<SupabaseClient>();
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let unsubscribe: (() => void) | undefined;
    request<{ url: string; publishable_key: string }>("/staging/config", "", { signal: controller.signal }).then((config) => {
      if (controller.signal.aborted) return;
      const auth = createClient(config.url, config.publishable_key, {
        auth: { flowType: "pkce", storage: window.sessionStorage },
      });
      const { data } = auth.auth.onAuthStateChange((_event, next) => {
        if (next && location.pathname.replace(/\/$/, "") === "/staging") {
          const saved = sessionStorage.getItem(returnKey);
          sessionStorage.removeItem(returnKey);
          location.replace(saved && returnPaths.has(saved) ? saved : "/");
          return;
        }
        setSession(next);
      });
      unsubscribe = () => data.subscription.unsubscribe();
      setClient(auth);
      const failure = new URLSearchParams(location.search).get("error_description");
      if (failure) {
        sessionStorage.removeItem(returnKey);
        setError(failure);
        history.replaceState(null, "", "/staging/");
      }
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => { controller.abort(); unsubscribe?.(); };
  }, [enabled]);

  async function signIn() {
    if (!client) return;
    setError("");
    sessionStorage.setItem(returnKey, returnPath);
    const { error: failure } = await client.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${location.origin}/staging/`, queryParams: { prompt: "select_account" } },
    });
    if (failure) {
      sessionStorage.removeItem(returnKey);
      setError(failure.message);
    }
  }

  async function signOut() {
    if (!client) return;
    const { error: failure } = await client.auth.signOut({ scope: "local" });
    if (failure) setError(failure.message);
  }

  return { session, token: session?.access_token ?? "", user: session?.user.id, ready: Boolean(client), error, signIn, signOut };
}

export function useProcessingUsage(token: string, user?: string) {
  const [record, setRecord] = useState<{ user: string; usage: ProcessingUsage }>();
  const [failure, setFailure] = useState<{ user: string; message: string }>();
  const [attempt, setAttempt] = useState(0);
  const refresh = () => setAttempt((value) => value + 1);

  useEffect(() => {
    if (!token || !user) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    request<ProcessingUsage>("/v1/me/processing-usage", token, { signal: controller.signal }).then((usage) => {
      if (controller.signal.aborted) return;
      setRecord({ user, usage });
      setFailure(undefined);
      const delay = Date.parse(usage.resets_at) - Date.now();
      if (Number.isFinite(delay) && delay < 86_400_000) {
        timer = setTimeout(() => setAttempt((value) => value + 1), Math.max(1000, delay + 1000));
      }
    }).catch((error) => {
      if (!controller.signal.aborted) setFailure({ user, message: error.message });
    });
    return () => { controller.abort(); clearTimeout(timer); };
  }, [token, user, attempt]);

  return {
    usage: token && record?.user === user ? record?.usage : undefined,
    error: token && failure?.user === user ? failure?.message : undefined,
    refresh,
  };
}

export function processingTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes} min ${remainder} sec` : `${minutes} min`;
}

export type HostedSession = ReturnType<typeof useHostedSession>;
