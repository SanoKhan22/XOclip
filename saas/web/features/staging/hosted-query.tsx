"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo, type ReactNode } from "react";
import { useHostedSession } from "./hosted-session";

export function HostedQueryProvider({ children }: { children: ReactNode }) {
  const { user } = useHostedSession(true, "/");
  // A new account starts with a new cache, even when both accounts use the same origin.
  const client = useMemo(() => new QueryClient({
    defaultOptions: { queries: { staleTime: 30_000, gcTime: 300_000, retry: false, refetchOnWindowFocus: false } },
  }), [user]);

  useEffect(() => () => client.clear(), [client]);
  return <QueryClientProvider key={user ?? "signed-out"} client={client}>{children}</QueryClientProvider>;
}
