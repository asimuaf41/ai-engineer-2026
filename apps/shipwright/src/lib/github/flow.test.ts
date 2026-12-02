import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseInstallation, classifyReturn } from "./flow.ts";

test("return: code only = they proved who they are", () => {
  assert.equal(classifyReturn({ code: "abc" }), "authorized");
});

test("return: code + installation (install or update) = connect it, as before", () => {
  assert.equal(classifyReturn({ code: "abc", installationId: 7, setupAction: "install" }), "installed");
  assert.equal(classifyReturn({ code: "abc", installationId: 7, setupAction: "update" }), "installed");
  assert.equal(classifyReturn({ code: "abc", installationId: 7 }), "installed");
});

test("return: a request to an org owner is never connected", () => {
  assert.equal(classifyReturn({ setupAction: "request", installationId: 7, code: "abc" }), "request");
  assert.equal(classifyReturn({ setupAction: "request" }), "request");
});

test("return: missing pieces are invalid (no code, an installation without a code, a setup action without an installation)", () => {
  assert.equal(classifyReturn({}), "invalid");
  assert.equal(classifyReturn({ installationId: 7 }), "invalid");
  assert.equal(classifyReturn({ code: "abc", setupAction: "install" }), "invalid");
});

test("installations: exactly one is connected, none or several go to GitHub's install page", () => {
  assert.deepEqual(chooseInstallation([{ id: 5 }]), { kind: "connect", id: 5 });
  assert.deepEqual(chooseInstallation([]), { kind: "install" });
  assert.deepEqual(chooseInstallation([{ id: 5 }, { id: 6 }]), { kind: "install" });
});
