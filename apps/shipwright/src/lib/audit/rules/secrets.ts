// Secret rules. Pure. They only ever see masked text (the index masks secrets before saving), and a finding never contains a value:
// the quote is a masked line, or the NAME of a setting, or an import line.
import { posix } from "node:path";
import type { Finding } from "../schema.ts";
import { clampQuote, escapeRegExp, findLine, makeFinding, rebuildLines, type LineMap } from "./text.ts";
import type { CodeFileRow, RuleInputs } from "./types.ts";

// The four from the brief, plus the other prefixes that publish a variable (Create React App, Nuxt, Gatsby).
const BROWSER_PREFIX = /^(?:NEXT_PUBLIC_|VITE_|EXPO_PUBLIC_|PUBLIC_|REACT_APP_|NUXT_PUBLIC_|GATSBY_)/;
const SECRET_WORDS = /SERVICE_ROLE|SECRET|PRIVATE|OPENAI_API_KEY|ANTHROPIC_API_KEY|STRIPE_SECRET/;
const SAFE_TO_PUBLISH = /(?:ANON|PUBLISHABLE)_KEY|_URL$/; // made to be public
const CODE_LANGUAGES = new Set(["ts", "tsx", "js", "jsx"]);
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];

const isCodeFile = (file: CodeFileRow) => CODE_LANGUAGES.has(file.language);
// A name that looks like a secret, with or without a browser prefix; keys made to be public never count.
const isSecretName = (name: string) => {
  const upper = name.toUpperCase();
  const rest = upper.slice(BROWSER_PREFIX.exec(upper)?.[0].length ?? 0);
  return SECRET_WORDS.test(rest) && !SAFE_TO_PUBLISH.test(rest);
};
const isPublicSecret = (name: string) => BROWSER_PREFIX.test(name.toUpperCase()) && isSecretName(name);

const linesOf = (inputs: RuleInputs, path: string): LineMap => rebuildLines(inputs.chunksByPath.get(path));

// ───────────── secrets.committed ─────────────

function committed(inputs: RuleInputs): Finding[] {
  const findings: Finding[] = [];
  for (const file of inputs.files) {
    if (file.redactions <= 0) continue;
    const hit = findLine(linesOf(inputs, file.path), /\[REDACTED:/);
    const count = file.redactions;
    findings.push(
      makeFinding({
        ruleId: "secrets.committed",
        title: "A secret was saved inside your code",
        summary: `This file contains ${count === 1 ? "a real-looking secret" : `${count} real-looking secrets`} (a key, password or token) that anyone with access to your repository can read. We hid the value in this report. Treat it as leaked: it may already be copied, and removing it from the file does not remove it from your history.`,
        fixHint: "Create a new key at the service that issued it (the old one is burned), put the new one in your host's environment settings, and keep this file out of the repository.",
        path: file.path,
        line: hit?.line ?? 1,
        symbol: null,
        quote: hit?.text ?? "[REDACTED]",
        evidenceSummary: `${count} secret ${count === 1 ? "value" : "values"} found and masked`,
      }),
    );
  }
  return findings;
}

// ───────────── secrets.public_prefix ─────────────

function publicPrefix(inputs: RuleInputs): Finding[] {
  const findings: Finding[] = [];
  for (const file of inputs.files) {
    if (!isCodeFile(file)) continue;
    for (const name of file.envVars) {
      if (!isPublicSecret(name)) continue;
      const hit = findLine(linesOf(inputs, file.path), new RegExp(`\\b${escapeRegExp(name)}\\b`));
      const master = /SERVICE_ROLE/i.test(name);
      findings.push(
        makeFinding({
          ruleId: "secrets.public_prefix",
          title: master ? "Your database's master key is sent to every visitor's browser" : "A secret key is sent to every visitor's browser",
          summary: `The setting ${name} starts with a prefix that copies its value into the code your website sends to browsers, so anyone can read it with two clicks. A key like this must only ever exist on your server.`,
          fixHint: `Rename it without the public prefix, read it only in server code, and create a new key at the service: the current one has to be treated as leaked.`,
          path: file.path,
          line: hit?.line ?? 1,
          symbol: name,
          quote: hit?.text ?? name,
          evidenceSummary: `${name} is read here and its name makes it public`,
        }),
      );
    }
  }
  return findings;
}

// ───────────── secrets.service_key_client ─────────────

// "@/x" means "src/x"; "./x" and "../x" are relative to the importing file. Packages ("react") are not files of the repo.
function resolveImport(from: string, specifier: string, known: Map<string, CodeFileRow>): CodeFileRow | null {
  let base: string;
  if (specifier.startsWith("@/")) base = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith("./") || specifier.startsWith("../")) base = posix.normalize(posix.join(posix.dirname(from), specifier));
  else return null;
  const bare = base.replace(/\.(?:js|jsx)$/, ""); // "./x.js" often means x.ts
  const tries = [base, ...EXTENSIONS.map((ext) => `${base}${ext}`), ...EXTENSIONS.map((ext) => `${base}/index${ext}`), ...EXTENSIONS.map((ext) => `${bare}${ext}`)];
  for (const candidate of tries) {
    const file = known.get(candidate);
    if (file) return file;
  }
  return null;
}

function serviceKeyInClient(inputs: RuleInputs): Finding[] {
  const findings: Finding[] = [];
  const known = new Map(inputs.files.map((file) => [file.path, file]));
  for (const file of inputs.files) {
    if (!file.isClient || !isCodeFile(file)) continue;

    // env var name -> how this client file can reach it: itself (via null) or through one import
    const reached = new Map<string, { via: string | null; serverOnly: boolean }>();
    for (const name of file.envVars) if (isSecretName(name)) reached.set(name, { via: null, serverOnly: false });
    for (const specifier of file.imports) {
      const target = resolveImport(file.path, specifier, known);
      // A "use server" file (kind server_action) never ships to the browser, so a client file calling it is the safe pattern.
      if (!target || target.path === file.path || !isCodeFile(target) || target.kind === "server_action") continue;
      for (const name of target.envVars) {
        if (isSecretName(name) && !reached.has(name)) reached.set(name, { via: specifier, serverOnly: target.imports.includes("server-only") });
      }
    }

    const lines = linesOf(inputs, file.path);
    for (const [name, how] of reached) {
      const hit = how.via === null ? findLine(lines, new RegExp(`\\b${escapeRegExp(name)}\\b`)) : findLine(lines, new RegExp(`(?:from|import)\\s*["']${escapeRegExp(how.via)}["']`));
      const where =
        how.via === null
          ? `This page runs in the visitor's browser and reads ${name} itself.`
          : `This page runs in the visitor's browser and imports "${how.via}", which reads ${name}.`;
      const serverOnlyNote = how.serverOnly
        ? ` That file is marked server-only, so this import will break your build, but it also shows that browser code is one step away from the key.`
        : "";
      findings.push(
        makeFinding({
          ruleId: "secrets.service_key_client",
          title: "Your database's master key can reach every visitor",
          summary: `${where} A secret key used in browser code ends up in the website's files, so every visitor gets full access to whatever that key protects.${serverOnlyNote}`,
          fixHint: "Do the work that needs the key on the server (an API route or a server action), call that from the page, and replace the key because it may already be exposed.",
          path: file.path,
          line: hit?.line ?? 1,
          symbol: name,
          quote: hit ? hit.text : clampQuote(how.via === null ? name : `from "${how.via}"`),
          evidenceSummary: how.via === null ? `Browser code reads ${name}` : `Browser code imports "${how.via}", which reads ${name}`,
        }),
      );
    }
  }
  return findings;
}

export function secretFindings(inputs: RuleInputs): Finding[] {
  return [...committed(inputs), ...publicPrefix(inputs), ...serviceKeyInClient(inputs)];
}
