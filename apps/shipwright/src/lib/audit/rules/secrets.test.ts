// repo-rules: allow-secret-samples
// This file tests the "secret key with a browser prefix" rule, so it MUST contain made-up variable names like that. They are
// samples (no values), the marker above is the house-rules hook's way to allow them in a file like this.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runRules } from "./index.ts";
import { inputsOf } from "./test-inputs.ts";

const rulesOf = (findings: { rule_id: string }[]) => findings.map((f) => f.rule_id);

// ───────────── secrets.committed ─────────────

test("committed: a file with masked secrets gives ONE finding, with the masked line and no value", () => {
  const findings = runRules(inputsOf({ path: ".env", kind: "config", redactions: 2, text: 'A=1\nSTRIPE_KEY="[REDACTED:stripe]"\nB="[REDACTED:env-value]"' }));
  assert.equal(findings.length, 1);
  const [finding] = findings;
  assert.equal(finding?.rule_id, "secrets.committed");
  assert.equal(finding?.severity, "critical");
  assert.equal(finding?.symbol, null);
  assert.equal(finding?.line, 2);
  assert.match(finding?.evidence.data.quote as string, /\[REDACTED:stripe\]/);
  assert.match(finding?.summary ?? "", /2 real-looking secrets/);
});

test("committed: a file with no redactions gives nothing", () => {
  assert.deepEqual(runRules(inputsOf({ path: ".env.example", kind: "config", text: "STRIPE_KEY=your-key-here" })), []);
});

test("committed: no chunk text still gives a finding (line 1, quote [REDACTED])", () => {
  const [finding] = runRules(inputsOf({ path: "config/keys.json", kind: "other", redactions: 1 }));
  assert.equal(finding?.line, 1);
  assert.equal(finding?.evidence.data.quote, "[REDACTED]");
});

test("committed: one finding per file", () => {
  const findings = runRules(inputsOf({ path: "a.ts", redactions: 1, text: 'const k = "[REDACTED:openai]";' }, { path: "b.ts", redactions: 3, text: 'x = "[REDACTED:aws]"' }));
  assert.equal(findings.length, 2);
});

// ───────────── secrets.public_prefix ─────────────

const flagged = [
  "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY",
  "VITE_API_SECRET",
  "EXPO_PUBLIC_PRIVATE_KEY",
  "PUBLIC_OPENAI_API_KEY",
  "NEXT_PUBLIC_ANTHROPIC_API_KEY",
  "NEXT_PUBLIC_STRIPE_SECRET_KEY",
];
const notFlagged = [
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  "SUPABASE_SECRET_KEY", // no browser prefix: fine on a server
  "OPENAI_API_KEY",
];

for (const name of flagged) {
  test(`public_prefix: ${name} is flagged`, () => {
    const findings = runRules(inputsOf({ path: "src/lib/a.ts", envVars: [name], text: `const x = process.env.${name};` }));
    assert.deepEqual(rulesOf(findings), ["secrets.public_prefix"]);
    assert.equal(findings[0]?.symbol, name);
    assert.equal(findings[0]?.severity, "critical");
  });
}

test("public_prefix: keys that are made to be public are not flagged", () => {
  for (const name of notFlagged) {
    assert.deepEqual(runRules(inputsOf({ path: "src/lib/a.ts", envVars: [name], text: `process.env.${name}` })), [], name);
  }
});

test("public_prefix: only code files count (an .env file lists names but does not 'read' them)", () => {
  const findings = runRules(inputsOf({ path: ".env", kind: "config", language: "other", envVars: ["NEXT_PUBLIC_SERVICE_ROLE_KEY"], text: "NEXT_PUBLIC_SERVICE_ROLE_KEY=x" }));
  assert.deepEqual(findings, []);
});

test("public_prefix: one finding per code file that reads it, with the line and the line text", () => {
  const name = "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY";
  const findings = runRules(
    inputsOf(
      { path: "src/lib/a.ts", envVars: [name], text: `import x from "y";\n\nconst key = process.env.${name}!;` },
      { path: "src/lib/b.ts", envVars: [name], text: `process.env.${name}` },
    ),
  );
  assert.equal(findings.length, 2);
  const a = findings.find((f) => f.file_path === "src/lib/a.ts");
  assert.equal(a?.line, 3);
  assert.match(a?.evidence.data.quote as string, /NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY/);
  assert.notEqual(a?.fingerprint, findings.find((f) => f.file_path === "src/lib/b.ts")?.fingerprint);
});

// ───────────── secrets.service_key_client ─────────────

const SECRET = "SUPABASE_SECRET_KEY";
const client = (path: string, over: object = {}) => ({ path, isClient: true, text: '"use client";\nimport { db } from "@/lib/db";\nexport const x = 1;', ...over });
const reader = (path: string, over: object = {}) => ({ path, envVars: [SECRET], text: `export const db = process.env.${SECRET};`, ...over });
const keyFindings = (...specs: Parameters<typeof inputsOf>) => runRules(inputsOf(...specs)).filter((f) => f.rule_id === "secrets.service_key_client");

test("service_key_client: a client file that reads a secret itself is flagged on the client file", () => {
  const found = keyFindings({ path: "src/app/a.tsx", isClient: true, envVars: [SECRET], text: `"use client";\nconst k = process.env.${SECRET};` });
  assert.equal(found.length, 1);
  assert.equal(found[0]?.file_path, "src/app/a.tsx");
  assert.equal(found[0]?.symbol, SECRET);
  assert.equal(found[0]?.line, 2);
  assert.equal(found[0]?.severity, "critical");
});

test("service_key_client: a client file importing a file that reads a secret ('@/' means src/)", () => {
  const found = keyFindings(client("src/app/a.tsx", { imports: ["@/lib/db"] }), reader("src/lib/db.ts"));
  assert.equal(found.length, 1);
  assert.equal(found[0]?.file_path, "src/app/a.tsx");
  assert.equal(found[0]?.symbol, SECRET);
  assert.equal(found[0]?.line, 2);
  assert.match(found[0]?.evidence.data.quote as string, /from "@\/lib\/db"/);
});

test("service_key_client: relative imports, .tsx files and index files resolve", () => {
  assert.equal(keyFindings(client("src/app/a.tsx", { imports: ["../lib/db"] }), reader("src/lib/db.ts")).length, 1);
  assert.equal(keyFindings(client("src/app/a.tsx", { imports: ["./client-db"] }), reader("src/app/client-db.tsx")).length, 1);
  assert.equal(keyFindings(client("src/app/a.tsx", { imports: ["@/lib/db"] }), reader("src/lib/db/index.ts")).length, 1);
  assert.equal(keyFindings(client("src/app/a.tsx", { imports: ["../lib/db.js"] }), reader("src/lib/db.ts")).length, 1);
});

test("service_key_client: nothing secret is read, so nothing is flagged", () => {
  const found = keyFindings(client("src/app/a.tsx", { imports: ["@/lib/db"] }), reader("src/lib/db.ts", { envVars: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"] }));
  assert.deepEqual(found, []);
});

test("service_key_client: a file that is not a client file is not flagged (a server importing a server file is normal)", () => {
  assert.deepEqual(keyFindings(client("src/app/api/route.ts", { isClient: false, imports: ["@/lib/db"] }), reader("src/lib/db.ts")), []);
});

test("service_key_client: only one hop (a client file two imports away is not flagged)", () => {
  const found = keyFindings(client("src/app/a.tsx", { imports: ["@/lib/middle"] }), { path: "src/lib/middle.ts", imports: ["@/lib/db"], text: "export * from './db'" }, reader("src/lib/db.ts"));
  assert.deepEqual(found, []);
});

test("service_key_client: importing a server-only file is flagged too, and the summary says the build would break", () => {
  const found = keyFindings(client("src/app/a.tsx", { imports: ["@/lib/admin"] }), reader("src/lib/admin.ts", { imports: ["server-only"] }));
  assert.equal(found.length, 1);
  assert.match(found[0]?.summary ?? "", /break your build/);
});

test("service_key_client: the server-only admin file itself is never flagged (it is not client code)", () => {
  const all = runRules(inputsOf(reader("src/lib/supabase-admin.ts", { imports: ["server-only", "@supabase/supabase-js"], envVars: ["NEXT_PUBLIC_SUPABASE_URL", SECRET] })));
  assert.deepEqual(all, []);
});

test("service_key_client: a client file with no chunk text still gets the finding, quoted from the import", () => {
  const found = keyFindings(client("src/components/box.tsx", { imports: ["@/lib/db"], text: undefined }), reader("src/lib/db.ts"));
  assert.equal(found.length, 1);
  assert.equal(found[0]?.line, 1);
  assert.equal(found[0]?.evidence.data.quote, 'from "@/lib/db"');
});

test("service_key_client: packages and unknown paths are ignored; the same secret through two imports is one finding", () => {
  assert.deepEqual(keyFindings(client("src/app/a.tsx", { imports: ["react", "@acme/db", "@/lib/missing"] }), reader("src/lib/db.ts")), []);
  const twice = keyFindings(client("src/app/a.tsx", { imports: ["@/lib/db", "@/lib/db2"] }), reader("src/lib/db.ts"), reader("src/lib/db2.ts"));
  assert.equal(twice.length, 1);
});

test("public_prefix: other frameworks' browser prefixes count too (Create React App, Nuxt, Gatsby)", () => {
  for (const name of ["REACT_APP_STRIPE_SECRET_KEY", "NUXT_PUBLIC_PRIVATE_TOKEN", "GATSBY_SERVICE_ROLE_KEY"]) {
    assert.deepEqual(rulesOf(runRules(inputsOf({ path: "src/a.ts", envVars: [name], text: `use(${name})` }))), ["secrets.public_prefix"], name);
  }
});

test("service_key_client: a client file calling a 'use server' action file is the safe pattern, not a finding", () => {
  const found = keyFindings(client("src/app/a.tsx", { imports: ["@/app/actions"] }), reader("src/app/actions.ts", { kind: "server_action" }));
  assert.deepEqual(found, []);
});

test("service_key_client: a name made to be public is not a secret even if it contains a secret-looking word", () => {
  const found = keyFindings(client("src/app/a.tsx", { imports: ["@/lib/db"] }), reader("src/lib/db.ts", { envVars: ["NEXT_PUBLIC_SECRET_SANTA_URL"] }));
  assert.deepEqual(found, []);
});

test("service_key_client: a secret with a browser prefix counts too (the Vibe Notes case)", () => {
  const found = keyFindings(client("src/app/a.tsx", { imports: ["@/lib/supabase"] }), reader("src/lib/supabase.ts", { envVars: ["NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY"] }));
  assert.equal(found[0]?.symbol, "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY");
});
