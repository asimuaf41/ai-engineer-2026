"use client";

// Who is signed in, asked from the BROWSER, so the public pages stay static (a server check would make every page dynamic).
// One small store for the whole page: the account menu and the header's "My app" link always agree, also right after Sign out.
import { useSyncExternalStore } from "react";
import { isSupabaseConfigured } from "@/lib/env.client";
import { createClient } from "@/lib/supabase/client";

export type AuthState = { status: "loading" } | { status: "out" } | { status: "in"; email: string | null };

const LOADING: AuthState = { status: "loading" };
const listeners = new Set<() => void>();
let current: AuthState = LOADING;

function publish(next: AuthState): void {
  current = next;
  for (const listener of listeners) listener();
}

// Only the newest answer counts: a slow, older one must never overwrite a newer one (or a Sign out).
let latest = 0;
let stopWatching: (() => void) | null = null;

// One Supabase listener for the whole page, started by the first component that asks and stopped by the last.
function watch(): () => void {
  if (!isSupabaseConfigured()) return () => {};
  const supabase = createClient();

  // getClaims() checks the token's signature. (getSession() would only read the cookie.)
  const refresh = async () => {
    const asked = ++latest;
    const { data } = await supabase.auth.getClaims();
    if (asked !== latest) return;
    const claims = data?.claims;
    publish(claims ? { status: "in", email: typeof claims.email === "string" ? claims.email : null } : { status: "out" });
  };

  void refresh();
  const { data: listener } = supabase.auth.onAuthStateChange((event) => {
    if (event === "INITIAL_SESSION") return; // already handled by the first refresh()
    // Don't call Supabase from inside this callback (it can deadlock); do it on the next tick.
    setTimeout(() => void refresh(), 0);
  });
  return () => listener.subscription.unsubscribe();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  stopWatching ??= watch();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopWatching?.();
    stopWatching = null;
  };
}

// Sign-out is a Server Action, so the browser client hears no event: the form says it here.
export function markSignedOut(): void {
  latest += 1;
  publish({ status: "out" });
}

export function useAuthState(): AuthState {
  return useSyncExternalStore(subscribe, () => current, () => LOADING);
}
