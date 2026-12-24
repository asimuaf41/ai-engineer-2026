// The host check, with made-up settings files. It never opens a real one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkSupabaseHost, hostLine, supabaseHost, urlInSettingsText } from "./env-host.ts";

const LOCAL = "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\n";

test("the printed line has the host only: no key, user, path or query", () => {
  const line = hostLine("https://user:secret@abcd.supabase.co/rest/v1?apikey=topsecret");
  assert.equal(line, "[env] Supabase host: abcd.supabase.co (hosted)");
  assert.equal(hostLine("http://127.0.0.1:54321"), "[env] Supabase host: 127.0.0.1:54321 (local)");
  assert.equal(hostLine(undefined), "[env] Supabase host: not set or not a URL");
  assert.equal(supabaseHost("not a url"), null);
});

test("only the Supabase URL line is read; quotes, comments and a later line are handled", () => {
  assert.equal(urlInSettingsText('OTHER=1\nexport NEXT_PUBLIC_SUPABASE_URL="https://a.supabase.co" # hosted\n'), "https://a.supabase.co");
  assert.equal(urlInSettingsText(`${LOCAL}NEXT_PUBLIC_SUPABASE_URL=https://b.supabase.co\n`), "https://b.supabase.co");
  assert.equal(urlInSettingsText(`# ${LOCAL}`), undefined);
});

test("the same host passes; another host, or none, fails and says both hosts", () => {
  assert.deepEqual(checkSupabaseHost("http://127.0.0.1:54321", LOCAL), { ok: true, host: "127.0.0.1:54321" });
  const wrong = checkSupabaseHost("https://abcd.supabase.co", LOCAL);
  assert.ok(!wrong.ok && wrong.message.includes("abcd.supabase.co") && wrong.message.includes("127.0.0.1:54321"));
  assert.equal(checkSupabaseHost(undefined, LOCAL).ok, false);
  assert.equal(checkSupabaseHost("http://127.0.0.1:54321", "").ok, false);
});

test("the env test command itself exits 1 on a different host and 0 on the same one", () => {
  const folder = mkdtempSync(join(tmpdir(), "host-check-"));
  try {
    const file = join(folder, "settings.txt");
    writeFileSync(file, LOCAL);
    const script = fileURLToPath(new URL("../../tests/env/host.test.ts", import.meta.url));
    const run = (url: string) => spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", script, file], { env: { NODE_ENV: "test", NEXT_PUBLIC_SUPABASE_URL: url }, encoding: "utf8" });
    assert.equal(run("http://127.0.0.1:54321").status, 0);
    const bad = run("https://abcd.supabase.co");
    assert.equal(bad.status, 1);
    assert.ok(bad.stdout.includes("abcd.supabase.co"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
