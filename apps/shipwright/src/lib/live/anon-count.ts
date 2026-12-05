// "How many rows can a stranger see?" (Day 17). ONE request: HEAD, with the public key, and only the Content-Range header is read.
// It is a HEAD on purpose: the server sends no body, so no row can ever reach us. Never GET.
import { isPublicKey } from "./public-key.ts";
import type { ReadyTarget, StrangerCount } from "./types.ts";

// "0-2/3" or "*/3" -> 3. "*/*" or anything else -> null.
export function countFromContentRange(header: string | null): number | null {
  const match = header === null ? null : /\/(\d+)\s*$/.exec(header);
  return match ? Number(match[1]) : null;
}

export async function countAsStranger(
  target: Pick<ReadyTarget, "restUrl" | "publicKey">,
  table: string,
  options: { send?: typeof fetch; signal?: AbortSignal } = {},
): Promise<StrangerCount> {
  if (!isPublicKey(target.publicKey)) throw new Error("Refusing to send a key that is not a public Supabase key.");
  const send = options.send ?? fetch;
  const response = await send(`${target.restUrl}/${encodeURIComponent(table)}?select=*`, {
    method: "HEAD",
    headers: { apikey: target.publicKey, Prefer: "count=exact" },
    cache: "no-store",
    redirect: "error", // never carry the key somewhere else
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const ok = response.status === 200 || response.status === 206;
  return { httpStatus: response.status, count: ok ? countFromContentRange(response.headers.get("content-range")) : null };
}
