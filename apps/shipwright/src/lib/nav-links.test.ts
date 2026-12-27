import assert from "node:assert/strict";
import { test } from "node:test";
import { NAV_LINKS, navLinks } from "./nav-links.ts";

test("signed out: the links are unchanged", () => {
  assert.deepEqual(navLinks(false), [...NAV_LINKS]);
});

test("signed in: one extra link, My app, just before the Dashboard, which stays as it was", () => {
  const links = navLinks(true);
  const at = links.findIndex((link) => link.href === "/my-apps");
  assert.equal(links[at]?.label, "My app");
  assert.deepEqual(links[at + 1], { href: "/dashboard", label: "Dashboard" });
  assert.deepEqual(links.filter((link) => link.href !== "/my-apps"), [...NAV_LINKS]);
});
