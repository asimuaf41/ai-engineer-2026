import assert from "node:assert/strict";
import { test } from "node:test";
import { hashInviteToken, isInviteToken, makeInviteToken } from "./token.ts";

test("a new token has the right shape and is different every time", () => {
  const first = makeInviteToken();
  assert.equal(isInviteToken(first), true);
  assert.notEqual(first, makeInviteToken());
});

test("only the hash is stored: 64 hex characters, the same for the same token, and not the token itself", () => {
  const token = makeInviteToken();
  const hash = hashInviteToken(token);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, hashInviteToken(token));
  assert.ok(!hash.includes(token));
});

test("anything that could not be a token is refused", () => {
  for (const value of ["", "abc", "a".repeat(44), "../".repeat(15).slice(0, 43)]) assert.equal(isInviteToken(value), false);
});
