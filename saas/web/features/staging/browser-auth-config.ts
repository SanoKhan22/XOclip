import { request } from "./staging-client";

type AuthConfig = { url: string; publishable_key: string };

export function browserAuthConfig(signal: AbortSignal): Promise<AuthConfig> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (url && publishableKey) return Promise.resolve({ url, publishable_key: publishableKey });
  return request<AuthConfig>("/staging/config", "", { signal });
}
