// The one-click unsubscribe link: "<org id>.<user id>.<signature>". Only we can sign it (HMAC with DIGEST_SECRET), so nobody can
// unsubscribe somebody else by guessing ids. It has no expiry on purpose: an unsubscribe link in an old email must keep working.
// No Next.js and no env here (the caller passes the secret), so it is unit-tested.
import { createHmac } from "node:crypto";
import { safeEqual } from "../oauth-state-core.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const mac = (body: string, secret: string): string => createHmac("sha256", secret).update(`digest-unsubscribe:${body}`).digest("base64url");

export function signUnsubscribe(orgId: string, userId: string, secret: string): string {
  const body = `${orgId}.${userId}`;
  return `${body}.${mac(body, secret)}`;
}

export type UnsubscribeTarget = { orgId: string; userId: string };

// null for anything wrong: bad shape, not ids, or a signature that doesn't match. The caller shows one calm "this link doesn't work".
export function verifyUnsubscribe(token: unknown, secret: string): UnsubscribeTarget | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const [orgId, userId, signature, ...rest] = token.split(".");
  if (!orgId || !userId || !signature || rest.length > 0) return null;
  if (!UUID.test(orgId) || !UUID.test(userId)) return null;
  return safeEqual(signature, mac(`${orgId}.${userId}`, secret)) ? { orgId, userId } : null;
}
