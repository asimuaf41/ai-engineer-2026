// The secret part of an invite link. The link holds the token; the database holds only its sha256, so reading the
// database gives nobody a working link. Pure code (node:crypto only) so it is easy to test.
import { createHash, randomBytes } from "node:crypto";

// 32 random bytes written as base64url: 43 characters of A-Z a-z 0-9 - _
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const makeInviteToken = (): string => randomBytes(32).toString("base64url");
export const hashInviteToken = (token: string): string => createHash("sha256").update(token).digest("hex");
export const isInviteToken = (value: string): boolean => TOKEN_PATTERN.test(value);
