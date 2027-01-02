import assert from "node:assert/strict";
import { test } from "node:test";
import { appStatus } from "./status.ts";

const app = (latestIndex: string | null, hasReadyIndex = false, hasAudit = false) => appStatus({ latestIndex, hasReadyIndex, hasAudit });

test("a new app, or one whose only index run failed, needs indexing", () => {
  assert.equal(app(null), "needs_indexing");
  assert.equal(app("failed"), "needs_indexing");
});

test("a running index wins over an earlier audit", () => {
  assert.equal(app("queued"), "indexing");
  assert.equal(app("running", true, true), "indexing");
});

test("an older ready index still counts when a newer run failed", () => {
  assert.equal(app("failed", true), "ready");
  assert.equal(app("ready", true, true), "audited");
});
