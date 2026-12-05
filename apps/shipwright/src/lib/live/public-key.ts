import { jwtRole } from "./jwt.ts";

// Is this really a PUBLIC Supabase key? The database already refuses anything else; this is the last look before a key is sent.
export function isPublicKey(key: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]{10,200}$/.test(key)) return true;
  const parts = key.split(".");
  if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part)) || key.length > 600) return false;
  return jwtRole(key) === "anon";
}
