// Who is calling /api/v1? Two doors, one answer: the phone sends "Authorization: Bearer <jwt>", the website sends its cookie.
// Either way we get a Supabase client that acts AS that user, so row-level security applies. Never the admin client.
// The token is never logged.
import "server-only";
import type { Database } from "@repo/db";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "@/lib/env.client";
import { createClient as createCookieClient } from "@/lib/supabase/server";

export type ApiUser = { supabase: SupabaseClient<Database>; userId: string };

const BEARER = /^Bearer\s+(\S+)$/i;

export async function getApiUser(req: Request): Promise<ApiUser | null> {
  const config = getSupabasePublicConfig();
  if (!config) return null;

  const header = req.headers.get("authorization");
  if (header !== null) {
    const token = BEARER.exec(header.trim())?.[1];
    if (!token) return null;
    const supabase = createSupabaseClient<Database>(config.url, config.publishableKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await supabase.auth.getClaims(token);
    const userId = data?.claims.sub;
    if (error || !userId) return null;
    return { supabase, userId };
  }

  const supabase = await createCookieClient();
  const { data, error } = await supabase.auth.getClaims();
  const userId = data?.claims.sub;
  if (error || !userId) return null;
  return { supabase, userId };
}
