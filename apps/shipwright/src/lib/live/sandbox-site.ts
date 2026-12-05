// The development sandbox website (Day 17): which address, for which app. Server only; always "none" in production.
import "server-only";
import { env, isProduction } from "@/env";
import { isLocalUrl } from "./target-core";

// The one app the sandbox belongs to (null in production).
export const sandboxAppId = (): string | null => (isProduction() ? null : (env.SHIPWRIGHT_SANDBOX_APP_ID ?? null));

export function sandboxSiteFor(appId: string): { url: string; allowLocalOrigin: string } | null {
  const site = env.SHIPWRIGHT_SANDBOX_SITE_URL;
  if (isProduction() || !site || appId !== env.SHIPWRIGHT_SANDBOX_APP_ID || !isLocalUrl(site)) return null;
  return { url: site, allowLocalOrigin: new URL(site).origin };
}
