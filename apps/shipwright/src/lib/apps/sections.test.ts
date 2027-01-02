import assert from "node:assert/strict";
import { test } from "node:test";
import { APP_TABS, appHref, parseAppPath, selectedAppId } from "./sections.ts";

test("the section is read from the path, and a fix counts as part of the audit", () => {
  assert.deepEqual(parseAppPath("/o/acme/apps/a1"), { appId: "a1", section: "overview" });
  assert.deepEqual(parseAppPath("/o/acme/apps/a1/code"), { appId: "a1", section: "code" });
  assert.deepEqual(parseAppPath("/o/acme/apps/a1/fixes/f1"), { appId: "a1", section: "audit" });
});

test("outside an app there is nothing to switch", () => {
  assert.equal(parseAppPath("/o/acme"), null);
  assert.equal(parseAppPath("/o/acme/connect"), null);
});

test("switching apps keeps the section", () => {
  const at = parseAppPath("/o/acme/apps/a1/audit");
  assert.equal(appHref("acme", "a2", at?.section ?? "overview"), "/o/acme/apps/a2/audit");
  assert.equal(appHref("acme", "a2", "overview"), "/o/acme/apps/a2");
});

test("only the working sections are tabs", () => {
  assert.deepEqual(APP_TABS.map((tab) => tab.id), ["overview", "audit", "code"]);
});

test("the selected app comes from the path, or from ?app= on the connect page only", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  assert.equal(selectedAppId("/o/acme/apps/a1/billing", null), "a1");
  assert.equal(selectedAppId("/o/acme/connect", id), id);
  assert.equal(selectedAppId("/o/acme/connect", "../x"), undefined);
  assert.equal(selectedAppId("/o/acme/connect", null), undefined);
  assert.equal(selectedAppId("/o/acme", id), undefined);
});
