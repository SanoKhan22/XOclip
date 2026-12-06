"use client";

import { useQuery } from "@tanstack/react-query";
import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from "react";

import { sessionToken, sessionUser } from "./session-shape.mjs";
import { browserAuthConfig } from "./browser-auth-config";
import { request, type ProcessingUsage } from "./staging-client";

const returnKey = "xoclip-hosted-home-return";
const returnPaths = new Set(["/", "/videos/", "/settings/profile/", "/settings/ai/", "/usage/", "/creators/"]);

function useSupabaseSession(enabled: boolean) {
  const [client, setClient] = useState<SupabaseClient>();
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState("");
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let unsubscribe: (() => void) | undefined;
    browserAuthConfig(controller.signal).then((config) => {
      if (controller.signal.aborted) return;
      const auth = createClient(config.url, config.publishable_key, {
        auth: { flowType: "pkce", storage: window.sessionStorage },
      });
      let returning = false;
      const { data } = auth.auth.onAuthStateChange((_event, next) => {
        if (next && location.pathname.replace(/\/$/, "") === "/staging") {
          // Supabase can emit SIGNED_IN and INITIAL_SESSION during the same callback.
          if (returning) return;
          returning = true;
          const saved = sessionStorage.getItem(returnKey);
          sessionStorage.removeItem(returnKey);
          location.replace(saved && returnPaths.has(saved) ? saved : "/");
          return;
        }
        setSession(next);
        setInitialized(true);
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

  async function signIn(returnPath: string) {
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

  return { session, token: sessionToken(session), user: sessionUser(session), ready: Boolean(client) && initialized, error, signIn, signOut };
}

const SessionContext = createContext<ReturnType<typeof useSupabaseSession> | null>(null);

export function HostedSessionProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const account = useSupabaseSession(enabled);
  return createElement(SessionContext.Provider, { value: account }, children);
}

export function useHostedSession(enabled: boolean, returnPath: string) {
  const account = useContext(SessionContext);
  const session = enabled ? account?.session : null;
  return {
    session, token: sessionToken(session), user: sessionUser(session),
    ready: enabled && Boolean(account?.ready), error: enabled ? account?.error ?? "" : "",
    signIn: () => account?.signIn(returnPath),
    signOut: () => account?.signOut(),
  };
}

export function useProcessingUsage(token: string, user?: string) {
  const query = useQuery({
    // The provider owns a separate client for each signed-in account.
    queryKey: ["hosted-usage"],
    enabled: Boolean(token && user),
    queryFn: ({ signal }) => request<ProcessingUsage>("/v1/me/processing-usage", token, { signal }),
  });
  const refresh = query.refetch;
  const resetsAt = token ? query.data?.resets_at : undefined;
  useEffect(() => {
    const delay = resetsAt ? Date.parse(resetsAt) - Date.now() : Infinity;
    if (delay >= 0 && delay < 86_400_000) {
      const timer = setTimeout(() => { void refresh(); }, delay + 1000);
      return () => clearTimeout(timer);
    }
  }, [resetsAt, refresh]);

  return { usage: token ? query.data : undefined, error: token ? query.error?.message : undefined,
    refresh: () => { if (token) void refresh(); } };
}

export function processingTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes} min ${remainder} sec` : `${minutes} min`;
}

export type HostedSession = ReturnType<typeof useHostedSession>;
