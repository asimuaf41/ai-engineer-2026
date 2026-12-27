import assert from "node:assert/strict";
import { test } from "node:test";
import { destination } from "./my-apps.ts";

const org = { id: "o1", name: "Acme", slug: "acme" };
const other = { id: "o2", name: "Beta", slug: "beta" };
const app = { id: "a1", orgId: "o1", repoFullName: "acme/web" };

test("no workspace: create one", () => {
  assert.deepEqual(destination([], []), { redirect: "/onboarding" });
});

test("no app: connect one in the first workspace", () => {
  assert.deepEqual(destination([org, other], []), { redirect: "/o/acme/connect" });
});

test("one app: straight to it, in its own workspace", () => {
  assert.deepEqual(destination([org, other], [{ ...app, orgId: "o2" }]), { redirect: "/o/beta/apps/a1" });
});

test("two or more apps: a picker with the workspace of each", () => {
  const second = { id: "a2", orgId: "o2", repoFullName: "beta/api" };
  assert.deepEqual(destination([org, other], [app, second]), {
    choose: [
      { id: "a1", repoFullName: "acme/web", orgName: "Acme", href: "/o/acme/apps/a1" },
      { id: "a2", repoFullName: "beta/api", orgName: "Beta", href: "/o/beta/apps/a2" },
    ],
  });
});

test("an app of a workspace I am not a member of is left out", () => {
  assert.deepEqual(destination([org], [app, { id: "a3", orgId: "nope", repoFullName: "x/y" }]), { redirect: "/o/acme/apps/a1" });
});
