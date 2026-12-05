// The check behind the "public key" field (Day 17). Pure. A secret key must never be saved, shown again or logged.
import { jwtRole } from "./jwt.ts";
import { isPublicKey } from "./public-key.ts";

export const SECRET_KEY_MESSAGE = "That's your SECRET key. Don't paste it anywhere. Use the publishable key (Supabase → Project Settings → API Keys).";
const NOT_A_KEY = "That doesn't look like a Supabase publishable key. It starts with sb_publishable_ (Supabase → Project Settings → API Keys).";

// Looks anywhere in what was pasted, so spaces, quotes or "Bearer " in front do not hide a secret.
function looksSecret(text: string): boolean {
  if (/sb_secret_|sbp_[A-Za-z0-9]{8,}/.test(text)) return true;
  return [...text.matchAll(/eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g)].some(([token]) => jwtRole(token) === "service_role");
}

export function checkKeyInput(input: string): { ok: true; key: string | null } | { ok: false; error: string } {
  const text = input.trim();
  if (text === "") return { ok: true, key: null };
  if (looksSecret(text)) return { ok: false, error: SECRET_KEY_MESSAGE };
  return isPublicKey(text) ? { ok: true, key: text } : { ok: false, error: NOT_A_KEY };
}
