// Fails when the database this process would use is not the one your settings file lists. You give it the file, on your own machine:
//
//   cd apps/shipwright
//   node --env-file=<your settings file> tests/env/host.test.ts <the same file>
//
// It reads one line of that file (the Supabase URL) and prints hosts only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkSupabaseHost, hostLine } from "../../src/lib/env-host.ts";

test("the Supabase host in use is the one the settings file lists", () => {
  const file = process.argv[2];
  assert.ok(file, "Give the settings file as the argument (see the top of this file).");
  const used = process.env.NEXT_PUBLIC_SUPABASE_URL;
  console.log(hostLine(used));
  const result = checkSupabaseHost(used, readFileSync(file, "utf8"));
  assert.ok(result.ok, result.ok ? "" : result.message);
});
