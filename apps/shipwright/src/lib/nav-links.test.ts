import assert from "node:assert/strict";
import { test } from "node:test";
import { NAV_LINKS, navLinks } from "./nav-links.ts";

test("signed out: the links are unchanged", () => {
  assert.deepEqual(navLinks(false), [...NAV_LINKS]);
});

test("signed in: no Pricing and no My app (both live in the account menu), everything else stays in order", () => {
  assert.deepEqual(
    navLinks(true).map((link) => link.href),
    ["/#how", "/demo", "/ask", "/dashboard", "/design"],
  );
});
