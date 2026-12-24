// repo-rules.mjs (PostToolUse hook)
// Runs AFTER Claude edits or writes a file and checks our house rules:
// no hardcoded model ids, no secret-looking public env vars, and shared
// package versions must come from the pnpm catalog. Broken rule = exit 2.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const CODE_FILE = /\.(ts|tsx|mts|js|mjs)$/;
const MODEL_STRING = /["'`]claude-[a-z0-9.-]+["'`]/;
const PUBLIC_SECRET = /NEXT_PUBLIC_\w*(SECRET|SERVICE_ROLE|PRIVATE|API_KEY|TOKEN)\w*/;
const APP_TS_FILE = /^(apps|packages)\/.+\.tsx?$/;
const OLD_MOTION_IMPORT = /from\s+["']framer-motion(?:\/[^"']*)?["']/;
const STAGGER_CHILDREN = /\bstaggerChildren\s*:/;
const SCROLL_LISTENER = /addEventListener\(\s*["']scroll["']/;
const OVERFLOW_X_HIDDEN = /\boverflow-x-hidden\b/;
const UNSAFE_HTML = /dangerouslySetInnerHTML/;
const OLD_AI_SDK = /\.toUIMessageStreamResponse\(|\bstepCountIs\(|\bmaxSteps\b|\bexperimental_throttle\b/;
const STREAM_TEXT = /\bstreamText\(/;
const SYSTEM_KEY = /^\s*system:/m;
const CATALOG_ONLY = [
  "next", "react", "react-dom", "typescript", "zod", "@anthropic-ai/sdk", "tailwindcss",
  "ai", "@ai-sdk/react", "@ai-sdk/anthropic", "@ai-sdk/provider", "streamdown",
  "@tanstack/react-table", "recharts", "cmdk", "nuqs",
];
const OLD_TABLE_API = /\buseReactTable\b|\bgetPaginationRowModel\b|(?<![.\w])get(?:Core|Sorted|Filtered)RowModel\(\)/;
const ERROR_FILE = /(^|\/)(global-)?error\.tsx$/;
const RESET = /\breset\b/;
const RETRY = /\bretry\b/;
const HEX_CHART_COLOR = /\s(?:fill|stroke|stopColor)=["']#[0-9a-f]{3,8}["']/i;
const IMAGE_PRIORITY = /<Image[^>]*\spriority\b/;
const RAW_IMG = /<img\s/;
const SATORI_FILE = /(^|\/)(opengraph|twitter)-image\.tsx$/;
const MOBILE_FILE = /^apps\/mobile\/.+\.tsx?$/;
const SHARED_FILE = /^packages\/ai\/src\/shared\/.+\.tsx?$/;
const IMPORT_SPECIFIER = /\b(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g;
const WEB_ONLY_MODULE = /^(?:react-dom|next)(?:\/|$)/;
const REPO_UI_MODULE = /^@repo\/ui(?:\/|$)/;
const REPO_AI_MODULE = /^@repo\/ai(?:\/|$)/;
// A "<" right after a word character is a TypeScript generic (useState<a>), not JSX.
const WEB_JSX_TAG = /(?<![\w$])<(?:div|span|p|button|a)(?=[\s/>])/;
const RN_JS_ANIMATION = /import\s+(?:type\s+)?\{[^}]*\b(?:Animated|PanResponder)\b[^}]*\}\s*from\s*["']react-native["']/;
const OLD_WORKLET_CALL = /\brunOn(?:JS|UI)\(/;
const GESTURE_V2_BUILDER = /\bGesture\.(?:Pan|Tap|LongPress)\(/;
const GORHOM_SHEET = /from\s*["']@gorhom\/bottom-sheet(?:\/[^"']*)?["']/;
const HAPTICS_CALL = /\bHaptics\./;
// Where code runs on the UI thread: a "worklet" directive or a gesture's onUpdate( callback.
const UI_THREAD_START = /["']worklet["']|\bonUpdate\(/g;
const MOBILE_SRC_FILE = /^apps\/mobile\/src\/.+\.tsx?$/;
const USE_CHAT_CALL = /\buseChat\s*[<(]/;
const RESUME_TRUE = /\bresume\s*:\s*true\b/;
const LINE_COMMENT = /^\s*\/\/.*$/gm;
// A typed address inside a string: localhost, 127.0.0.1, 192.168.x.x or 10.x.x.x.
const HARDCODED_ADDRESS =
  /["'`][^"'`\n]*(?:https?:\/\/(?:localhost|127\.0\.0\.1)|\b192\.168\.\d{1,3}\.\d{1,3}\b|\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b)[^"'`\n]*["'`]/;
const MARKDOWN_LIB = /^(?:streamdown|react-markdown|react-native-markdown-display)(?:\/|$)/;
// Value imports only: "import type" is fine because it is erased from the bundle.
const MODEL_CALL_IMPORT = /import\s+(?!type\b)\{[^}]*\b(?:streamText|generateText|tool)\b[^}]*\}\s*from\s*["']ai["']/;
const AI_SDK_PROVIDER_IMPORT =
  /import\s+(?!type\b)[^"';]*?from\s*["'](?:@anthropic-ai\/sdk|openai|@ai-sdk\/(?:anthropic|openai))(?:\/[^"']*)?["']/;
const MIGRATION_FILE = /^supabase\/migrations\/.+\.sql$/;
const SQL_COMMENT = /--[^\n]*|\/\*[\s\S]*?\*\//g;
const CREATE_PUBLIC_TABLE = /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?public\.("?)(\w+)\1/gi;
const CREATE_FUNCTION = /\bcreate\s+(?:or\s+replace\s+)?function\s+("?[\w]+"?\.)?("?\w+"?)\s*\(/gi;
const SECURITY_DEFINER = /\bsecurity\s+definer\b/i;
const SET_SEARCH_PATH = /\bset\s+search_path\b/i;
// "revoke all|execute on all functions in schema X from ..." or "revoke ... on function X.f(args) from ...". Captures the target and the grantee list.
const REVOKE_FUNCTIONS =
  /\brevoke\s+(?:all|execute)(?:\s+privileges)?\s+on\s+(?:all\s+functions\s+in\s+schema\s+("?\w+"?)|function\s+("?\w+"?\.\s*"?\w+"?)\s*\([^)]*\))\s+from\s+([^;]+);/gi;
const MUST_REVOKE_FROM = ["public", "anon", "authenticated"];
// Schemas where a security-definer function is allowed. "private" is not exposed by the API. "server" is, so it also needs the revokes.
const DEFINER_SCHEMAS = new Set(["private", "server"]);
const GRANT_TO_ANON = /\bgrant\b[^;]*\bto\b[^;]*\banon\b/i;
const SUPABASE_HOSTED_FLAG = /\bsupabase\b[^&|;]*--(?:remote|yes)\b/;
const NON_PUBLIC_ENV =/\bprocess\.env\.(?!EXPO_PUBLIC_)\w+/;
const EXPO_PUBLIC_SECRET = /EXPO_PUBLIC_\w*(?:KEY|SECRET|TOKEN|SERVICE_ROLE)\w*/;

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}

const filePath = input.tool_input?.file_path;
if (!filePath) process.exit(0);

const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const absolute = path.resolve(projectDir, filePath);
const relative = path.relative(projectDir, absolute).split(path.sep).join("/");

const outside = relative.startsWith("..") || path.isAbsolute(relative);
const generated = /(^|\/)(node_modules|\.next)\//.test(relative);
if (outside || generated || !existsSync(absolute)) process.exit(0);

const text = readFileSync(absolute, "utf8");
const problems = [];

if (CODE_FILE.test(relative)) {
  if (relative !== "packages/ai/src/models.ts" && MODEL_STRING.test(text)) {
    problems.push("Hardcoded Claude model id found. Import MODELS from @repo/ai/models instead.");
  }
  if (PUBLIC_SECRET.test(text) && !text.includes("repo-rules: allow-secret-samples")) {
    problems.push("Secret-looking NEXT_PUBLIC_ variable found (it would ship to the browser). Move it to a server-only env var.");
  }
}

if (path.posix.basename(relative) === "package.json" && relative !== "package.json") {
  try {
    const pkg = JSON.parse(text);
    for (const section of ["dependencies", "devDependencies"]) {
      for (const name of CATALOG_ONLY) {
        const version = pkg[section]?.[name];
        if (version !== undefined && version !== "catalog:") {
          problems.push(`${name} in ${section} is "${version}". Use "catalog:" so the version lives in pnpm-workspace.yaml.`);
        }
      }
    }
  } catch {
    problems.push("package.json is not valid JSON. Fix the syntax.");
  }
}

// Rule 5: Motion. The library was renamed from framer-motion to motion, and staggerChildren
// is deprecated, so catch both in app and package source before they spread.
if (APP_TS_FILE.test(relative)) {
  if (OLD_MOTION_IMPORT.test(text)) {
    problems.push('Import from "motion/react" (or "motion/react-client" in Server Components), not "framer-motion". The package was renamed; we only install motion.');
  }
  if (STAGGER_CHILDREN.test(text)) {
    problems.push('staggerChildren is deprecated. Use delayChildren: stagger(0.06) with stagger imported from "motion/react".');
  }
}

// Rule 6: Scroll. Scroll listeners re-render on every event, and overflow-x-hidden quietly
// breaks position: sticky, so catch both in app and package source.
if (APP_TS_FILE.test(relative)) {
  if (SCROLL_LISTENER.test(text)) {
    problems.push('Don\'t listen to scroll events. Use useScroll() from "motion/react" (MotionValues update the DOM without re-rendering) or CSS scroll-driven animations.');
  }
  if (OVERFLOW_X_HIDDEN.test(text)) {
    problems.push("overflow-x-hidden turns the element into a scroll container and breaks position: sticky inside it. Use overflow-x-clip (cuts the overflow, keeps sticky working).");
  }
}

// Rule 7: AI SDK 7 and AI UI. Block raw HTML, AI SDK 5/6 names, and a streamText that
// can't be stopped, so old patterns don't creep back in.
if (APP_TS_FILE.test(relative)) {
  if (UNSAFE_HTML.test(text)) {
    problems.push("dangerouslySetInnerHTML: never render model or user text as raw HTML. Use <Response> from @repo/ui/ai/response (Streamdown sanitizes it).");
  }
  const oldApi = OLD_AI_SDK.exec(text);
  if (oldApi) {
    const name = oldApi[0].replace(/^\./, "").replace(/\($/, "");
    problems.push(`"${name}" is AI SDK 5/6. We use AI SDK 7: createUIMessageStreamResponse + toUIMessageStream, isStepCount, throttle.`);
  }
  if (STREAM_TEXT.test(text)) {
    if (!text.includes("abortSignal")) {
      problems.push("streamText without abortSignal: the Stop button won't stop the model. Pass abortSignal: req.signal.");
    }
    if (SYSTEM_KEY.test(text)) {
      problems.push('streamText "system" is deprecated in AI SDK 7. Use "instructions".');
    }
  }
}

// Rule 8: Dashboards. Block TanStack Table v8 names, the old reset() error API, and hex
// colors in Recharts so tables, error boundaries and charts follow our current patterns.
if (APP_TS_FILE.test(relative)) {
  if (OLD_TABLE_API.test(text)) {
    problems.push("TanStack Table v8 API. We use v9: useTable({ features }) with tableFeatures({ ... }) and createSortedRowModel() / createFilteredRowModel() / createPaginatedRowModel().");
  }
  if (ERROR_FILE.test(relative) && RESET.test(text) && !RETRY.test(text)) {
    problems.push("Next 16.3+: error boundaries get retry() (re-fetches and re-renders). reset() only clears the error state. Use retry.");
  }
  if (text.includes("recharts") && HEX_CHART_COLOR.test(text)) {
    problems.push("Chart colors come from tokens: var(--color-<key>) from ChartContainer config, or var(--chart-N) / var(--success). Never hex.");
  }
}

// Rule 9: Images. next/image's priority prop is deprecated in Next 16 (use preload), and a raw <img>
// skips sizing and lazy loading. The opengraph-image and twitter-image files are exempt: Satori needs <img>.
if (APP_TS_FILE.test(relative)) {
  if (IMAGE_PRIORITY.test(text)) {
    problems.push('Next 16 deprecated priority on next/image. Use preload (or fetchPriority="high" / loading="eager").');
  }
  if (RAW_IMG.test(text) && !SATORI_FILE.test(relative)) {
    problems.push("Use next/image (sizes, lazy loading, no layout shift).");
  }
}

// Rule 10: Mobile. The phone bundle must not get web or server code, and the app can't keep secrets.
// packages/ai/src/shared is imported by web, server AND the phone, so it may only import itself.
if (MOBILE_FILE.test(relative)) {
  const specifiers = [...text.matchAll(IMPORT_SPECIFIER)].map((match) => match[1]);
  if (specifiers.some((spec) => WEB_ONLY_MODULE.test(spec) || (REPO_UI_MODULE.test(spec) && !spec.endsWith(".css")))) {
    problems.push("Web-only. In apps/mobile use react-native primitives and Uniwind classes.");
  }
  if (specifiers.some((spec) => REPO_AI_MODULE.test(spec) && spec !== "@repo/ai/shared")) {
    problems.push("Server code breaks the phone bundle. Import from @repo/ai/shared.");
  }
  if (WEB_JSX_TAG.test(text)) {
    problems.push("Use View / Text / Pressable / Link from expo-router.");
  }
  // app.config.ts runs on the build machine and never ships in the app, so it may read APP_VARIANT.
  if (NON_PUBLIC_ENV.test(text) && relative !== "apps/mobile/app.config.ts") {
    problems.push("Only EXPO_PUBLIC_ vars reach the app, and they are public. Secrets stay on the server.");
  }
  if (EXPO_PUBLIC_SECRET.test(text)) {
    problems.push("This looks like a secret. Anything in the app can be read by anyone.");
  }
}

// Rule 11: Native UI. Animations and gestures must run on the UI thread (Reanimated 4, Gesture Handler 3),
// and the triage sheet is a native formSheet route, not a sheet library (ADR 0010).
if (MOBILE_FILE.test(relative)) {
  if (RN_JS_ANIMATION.test(text)) {
    problems.push("Use react-native-reanimated / gesture-handler: they run on the UI thread.");
  }
  if (OLD_WORKLET_CALL.test(text)) {
    problems.push("Old Reanimated name. Use scheduleOnRN / scheduleOnUI from react-native-worklets.");
  }
  if (GESTURE_V2_BUILDER.test(text)) {
    problems.push("Gesture Handler 3: use usePanGesture / useTapGesture / useLongPressGesture.");
  }
  if (GORHOM_SHEET.test(text)) {
    problems.push("Use the native formSheet route (ADR 0010).");
  }
  // Simple check: look at the next 800 characters after a "worklet" / onUpdate( start. A Haptics call there
  // without a scheduleOnRN is flagged. It can be a false positive if the callback ended early; the message says how to fix it.
  const hapticsOnUiThread = [...text.matchAll(UI_THREAD_START)].some((start) => {
    const window = text.slice(start.index, start.index + 800);
    return HAPTICS_CALL.test(window) && !window.includes("scheduleOnRN");
  });
  if (hapticsOnUiThread) {
    problems.push("Haptics from the UI thread: wrap in scheduleOnRN and fire once.");
  }
}

// Rule 12: AI on mobile. Chat must stream (expo/fetch), models run on the server, and no address is typed by hand.
// api-url.ts may mention addresses in its comments; they are removed before checking.
if (MOBILE_SRC_FILE.test(relative)) {
  const specifiers = [...text.matchAll(IMPORT_SPECIFIER)].map((match) => match[1]);
  if (USE_CHAT_CALL.test(text) && !text.includes("expo/fetch") && !text.includes("createAskTransport")) {
    problems.push("Mobile chat needs a streaming fetch: use createAskTransport() from @/lib/ask.");
  }
  if (USE_CHAT_CALL.test(text) && RESUME_TRUE.test(text)) {
    problems.push("resume uses document visibility (web only).");
  }
  const code = relative === "apps/mobile/src/lib/api-url.ts" ? text.replace(LINE_COMMENT, "") : text;
  if (HARDCODED_ADDRESS.test(code)) {
    problems.push("Use apiUrl() from @/lib/api-url.");
  }
  if (specifiers.some((spec) => MARKDOWN_LIB.test(spec))) {
    problems.push("Use components/chat/markdown-lite.tsx (no web or unmaintained markdown libs).");
  }
  if (MODEL_CALL_IMPORT.test(text) || AI_SDK_PROVIDER_IMPORT.test(text)) {
    problems.push("Model calls run on the server (/api/chat). The app never holds an AI key.");
  }
}

// Rule 13: Database. Public tables need RLS, definer functions live in private (or in server, with revokes), applied migrations
// never change, and hosted changes (--remote / --yes) are run by hand, never from a package.json script (CLI v3).
if (MIGRATION_FILE.test(relative)) {
  const sql = text.replace(SQL_COMMENT, " ");
  for (const [, , table] of sql.matchAll(CREATE_PUBLIC_TABLE)) {
    const enableRls = new RegExp(
      `\\balter\\s+table\\s+(?:only\\s+)?(?:if\\s+exists\\s+)?public\\."?${table}"?\\s+enable\\s+row\\s+level\\s+security`,
      "i",
    );
    if (!enableRls.test(sql)) {
      problems.push(`Every public table needs RLS in the same migration (Day 13). Missing for public.${table}.`);
    }
  }
  // Who is revoked from EXECUTE, per target ("schema:server" or "fn:server.read_x"). Several revoke statements add up.
  const revoked = new Map();
  for (const [, schemaTarget, functionTarget, grantees] of sql.matchAll(REVOKE_FUNCTIONS)) {
    const target = schemaTarget
      ? `schema:${schemaTarget.replace(/"/g, "").toLowerCase()}`
      : `fn:${functionTarget.replace(/["\s]/g, "").toLowerCase()}`;
    const set = revoked.get(target) ?? new Set();
    for (const grantee of grantees.split(",")) set.add(grantee.trim().toLowerCase());
    revoked.set(target, set);
  }
  const revokedFromAll = (target) => MUST_REVOKE_FROM.every((role) => revoked.get(target)?.has(role));

  // Each function runs from its "create" to the next "create" (or the end of the file).
  const starts = [...sql.matchAll(CREATE_FUNCTION)];
  starts.forEach((start, index) => {
    const body = sql.slice(start.index, starts[index + 1]?.index ?? sql.length);
    if (!SECURITY_DEFINER.test(body)) return;
    const schema = (start[1] ?? "").replace(/[".]/g, "").toLowerCase();
    const name = start[2].replace(/"/g, "").toLowerCase();
    if (!DEFINER_SCHEMAS.has(schema)) {
      problems.push(`Security-definer functions live in the private schema (or in server, with revokes) and set search_path = ''. Check ${name}().`);
    } else if (!SET_SEARCH_PATH.test(body)) {
      problems.push(`Security-definer functions need set search_path = ''. Check ${schema}.${name}().`);
    } else if (schema === "server" && !revokedFromAll("schema:server") && !revokedFromAll(`fn:server.${name}`)) {
      problems.push(`server.${name}() is security definer, so this file must revoke execute on it from public, anon, authenticated (the API can reach the server schema).`);
    }
  });
  if (GRANT_TO_ANON.test(sql)) {
    problems.push("anon gets nothing by default. Add a policy + grant on purpose and explain it in the PR.");
  }
  // "On main" = the file exists in main's tree. "Changed" = it differs from main (this includes uncommitted edits).
  const git = (...args) => execFileSync("git", args, { cwd: projectDir, stdio: ["ignore", "pipe", "ignore"] }).toString();
  for (const base of ["main", "origin/main"]) {
    try {
      git("cat-file", "-e", `${base}:${relative}`);
      if (git("diff", base, "--name-only", "--", relative).trim()) {
        problems.push("Never edit an applied migration. Create a new one: pnpm exec supabase migration new <name>.");
      }
      break;
    } catch {
      // Not on this base (or no git / no such branch): try the next one. A brand-new migration ends up here and is fine.
    }
  }
}

if (path.posix.basename(relative) === "package.json") {
  try {
    const scripts = Object.values(JSON.parse(text).scripts ?? {});
    if (scripts.some((script) => typeof script === "string" && SUPABASE_HOSTED_FLAG.test(script))) {
      problems.push("Hosted changes are run by hand, not by scripts (CLI v3 safety).");
    }
  } catch {
    // Invalid JSON is already reported by the package.json check above.
  }
}

// Rule 15: Code index (Day 15). We read a customer's code, so it is only ever data: never run it, never write it to disk,
// never log it, and the embedding model id lives in one place (EMBEDDING). Comments are ignored; only real code is checked.
const CODE_INDEX_FILE = /^apps\/shipwright\/src\/lib\/code-index\/.+\.tsx?$/;
const EMBEDDING_MODEL_HOMES = new Set(["apps/shipwright/src/lib/ai/embeddings.ts", "apps/shipwright/src/lib/ai/embedding-config.ts"]);
const RUNS_OR_WRITES_CODE = [
  /\b(?:from|import|require)\s*\(?\s*["'](?:node:)?child_process["']/,
  /["'](?:execa|simple-git|isomorphic-git)["']/,
  // A call named exec( / spawn( on its own: "re.exec(text)" (a regex) has a "." before it and is fine.
  /(?<![.\w])(?:exec|execSync|execFile|execFileSync|spawn|spawnSync)\(/,
  /(?<![.\w])eval\(/,
  /\bnew\s+Function\(/,
  /\bfs\.write/,
  /writeFile/,
  /createWriteStream/,
];
const LOG_CALL_START = /\b(?:console|logger)\.(?:log|info|warn|error|debug)\s*\(/g;
const CODE_WORDS = /\b(?:content|text|embedText|snippet)\b/;
const EMBEDDING_MODEL_ID = /["'`](?:voyage-|text-embedding-)/;

if (CODE_INDEX_FILE.test(relative)) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, "");
  if (RUNS_OR_WRITES_CODE.some((pattern) => pattern.test(code))) {
    problems.push("We never run or write a customer's code (Day 15). Read it in memory as text.");
  }
  // The whole log call, up to its closing parenthesis (so a call over several lines is checked too).
  const logsCode = [...code.matchAll(LOG_CALL_START)].some((match) => {
    let depth = 1;
    let end = match.index + match[0].length;
    while (end < code.length && depth > 0) {
      if (code[end] === "(") depth++;
      else if (code[end] === ")") depth--;
      end++;
    }
    return CODE_WORDS.test(code.slice(match.index, end));
  });
  if (logsCode) problems.push("Never log customer code. Log ids, counts and timings.");
  if (!EMBEDDING_MODEL_HOMES.has(relative) && EMBEDDING_MODEL_ID.test(code)) {
    problems.push("One place for the embedding model (EMBEDDING).");
  }
}

// Rule 16: Audit agents (Day 16). Agents only READ (writes go through audit/db.ts after verification), forced tool use is ignored by our
// audit model, model ids live in one file, and prompts explain instead of shouting. Comments are ignored; test files may hold sample customer code.
const AUDIT_AGENT_FILE = /^apps\/shipwright\/src\/lib\/audit\/(?:agents|prompts)\/.+\.tsx?$/;
const AUDIT_PROMPT_FILE = /^apps\/shipwright\/src\/lib\/audit\/prompts\/.+\.tsx?$/;
const SHIPWRIGHT_SRC_FILE = /^apps\/shipwright\/(?:src|scripts)\/.+\.tsx?$/;
const AUDIT_TEST_FILE = /(?:\.test\.tsx?|\/test-helpers\.tsx?)$/;
const SHIPWRIGHT_MODEL_HOME = "apps/shipwright/src/lib/ai/models.ts";
const AGENT_WRITES = [/\.(?:insert|update|delete|upsert|rpc)\s*\(/, /octokit/i, /(?<![.\w$])fetch\s*[(<]/];
const FORCED_TOOL_USE = /\btoolChoice\s*:\s*(?:["'`]required["'`]|\{\s*type\s*:\s*["'`]tool["'`])/;
const CLAUDE_MODEL_ID = /claude-(?:opus|sonnet|haiku|fable)-/;
const SHOUTING = /\b(?:CRITICAL|MUST|NEVER EVER)\b/;

// Removes comments but not text that only LOOKS like one: a "/*" inside a string ("src/*") or a "// ..." line inside a template literal
// (a prompt) stays, so a real violation next to it can not hide. Template literals are kept whole (a "${...}" inside one is not parsed).
function stripComments(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < source.length && source[j] !== c && (c === "`" || source[j] !== "\n")) j += source[j] === "\\" ? 2 : 1;
      out += source.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      out += " ";
      i = end === -1 ? source.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

if (SHIPWRIGHT_SRC_FILE.test(relative)) {
  const code = stripComments(text);
  if (AUDIT_AGENT_FILE.test(relative) && !AUDIT_TEST_FILE.test(relative) && AGENT_WRITES.some((pattern) => pattern.test(code))) {
    problems.push("Audit agents are read-only (Day 16). Writes go through src/lib/audit/db.ts after verification.");
  }
  if (FORCED_TOOL_USE.test(code)) {
    problems.push("Forced tool use is silently ignored by our audit model. Steer with the prompt and check the result.");
  }
  if (relative !== SHIPWRIGHT_MODEL_HOME && CLAUDE_MODEL_ID.test(code)) {
    problems.push("One place for model ids (AUDIT_MODEL, CHAT_MODEL).");
  }
  if (AUDIT_PROMPT_FILE.test(relative) && SHOUTING.test(code)) {
    problems.push("Explain why instead of shouting (Day 16 Part P).");
  }
}

// Rule 17: Live checks (Day 17) only look at a founder's database and site: no writes, one POST (the read-only SQL endpoint), no reading rows.
// Comments and test files are ignored. createHash().update() is hashing, not a write.
const LIVE_FILE = /^apps\/shipwright\/src\/lib\/live\/.+\.tsx?$/;
const LIVE_SQL_HOME = "apps/shipwright/src/lib/live/sql-hosted.ts";
const HASH_UPDATE = /\bcreateHash\([^()]*\)\s*\.update\(/g;
const LIVE_WRITE_CALL = /\.(?:rpc|insert|update|delete|upsert)\s*(?:<[^()]*>)?\(/;
const httpMethod = (verbs) => new RegExp(`\\bmethod["']?\\s*:\\s*["'\`](?:${verbs})["'\`]`, "gi");
const SQL_ENDPOINT = /\/database\/query[^"'`\s]*/g;

if (LIVE_FILE.test(relative) && !AUDIT_TEST_FILE.test(relative)) {
  const code = stripComments(text);
  if (LIVE_WRITE_CALL.test(code.replace(HASH_UPDATE, "hash(")) || httpMethod("PUT|PATCH|DELETE").test(code)) {
    problems.push("Live checks are read-only (Day 17).");
  }
  const posts = [...code.matchAll(httpMethod("POST"))].length;
  const endpoints = [...code.matchAll(SQL_ENDPOINT)].map((match) => match[0]);
  const readOnly = endpoints.filter((url) => url.endsWith("/read-only")).length;
  // Each POST needs its own read-only address, and only in the one file that talks to that endpoint.
  if (readOnly < endpoints.length || (posts > 0 && (relative !== LIVE_SQL_HOME || posts > readOnly))) {
    problems.push("Only the read-only SQL endpoint.");
  }
  if (httpMethod("GET").test(code) && code.includes("/rest/v1")) {
    problems.push("Count, don't read: use HEAD with Prefer: count=exact.");
  }
}

// Rule 18: Fix PRs (Day 18). The fix code only creates a shipwright/ branch and opens a PR: it never merges, forces or writes to another
// branch, and a diff is customer code, so it is shown as text. Comments and test files are ignored (a test may name the calls it forbids).
const FIX_LIB_FILE = /^apps\/shipwright\/src\/lib\/fix\/.+\.tsx?$/;
const FIX_UI_FILE = /^apps\/shipwright\/src\/components\/fix\/.+\.tsx?$/;
const FIX_FORBIDDEN_CALLS = [
  /\bpulls\.merge\b/,
  /\.merge\s*\(/,
  /\bupdateRef\b/,
  /\bdeleteRef\b/,
  /\bforce[\"']?\s*:\s*true\b/,
  /\bcreateOrUpdateFileContents\b/,
  /\bgit\s+push\b/,
  // Only an import or require: guard.ts holds the word inside a regex that REFUSES it, which is fine.
  /\b(?:from|import|require)\s*\(?\s*["'](?:node:)?child_process["']/,
];
// "heads/" must be followed by shipwright/ or by a variable (${...}: the branch name is built and checked in branch.ts). "heads/main" is blocked.
const FIX_OTHER_BRANCH = /(?<![\w-])heads\/(?!shipwright\/|\$\{)/;

if (FIX_LIB_FILE.test(relative) && !AUDIT_TEST_FILE.test(relative)) {
  const code = stripComments(text);
  if (FIX_FORBIDDEN_CALLS.some((pattern) => pattern.test(code))) {
    problems.push("Fix PRs only create a shipwright/ branch and a PR. Never merge, force or write to other branches (Day 18).");
  }
  if (FIX_OTHER_BRANCH.test(code)) problems.push("Only shipwright/fix-... branches.");
}
if (FIX_UI_FILE.test(relative) && !AUDIT_TEST_FILE.test(relative) && UNSAFE_HTML.test(stripComments(text))) {
  problems.push("Diffs are customer code: render as text.");
}

// Rule 19: Durable workflows (Day 19). Long jobs run in Inngest, and what a workflow may do is fenced in: no dev mode in code, no after() for an
// audit or a fix, one place that mints realtime tokens, and no extra step just to send a nudge. Comments and test files are ignored.
const INNGEST_FILE = /^apps\/shipwright\/src\/inngest\/.+\.tsx?$/;
const LONG_JOB_FILE = /^apps\/shipwright\/src\/(?:lib\/(?:audit|fix)\/|app\/\(private\)\/o\/[^/]+\/apps\/[^/]+\/(?:audit|fixes)\/).+\.tsx?$/;
const SHIPWRIGHT_CODE_FILE = /^apps\/shipwright\/(?:src|scripts)\/.+\.tsx?$/;
const REALTIME_TOKEN_HOME = "apps/shipwright/src/lib/realtime/token.ts";
const INNGEST_IS_DEV = /\bisDev\b/;
// A call named after(...), or an import that renames it (`import { after as later }`), which would hide the call.
const AFTER_CALL = /(?<![.\w$])after\s*\(|\bafter\s+as\b/;
const REALTIME_TOKEN_CALL = /\bgetClientSubscriptionToken\b/;
// Any use of step.realtime (also with spaces or line breaks around the dots) is a nudge that costs its own step.
const STEP_REALTIME_PUBLISH = /\bstep\s*\.\s*realtime\b/;

if (!AUDIT_TEST_FILE.test(relative)) {
  const durable = SHIPWRIGHT_CODE_FILE.test(relative) ? stripComments(text) : "";
  if (INNGEST_FILE.test(relative) && INNGEST_IS_DEV.test(durable)) {
    problems.push("Use INNGEST_DEV=1 in .env.local only. Dev mode in code turns off signature checks in production (Day 19).");
  }
  if (LONG_JOB_FILE.test(relative) && AFTER_CALL.test(durable)) {
    problems.push("Long jobs run in Inngest workflows, not after() (Day 19).");
  }
  if (relative !== REALTIME_TOKEN_HOME && REALTIME_TOKEN_CALL.test(durable)) {
    problems.push("Mint realtime tokens only after the org check in token.ts.");
  }
  if (INNGEST_FILE.test(relative) && STEP_REALTIME_PUBLISH.test(durable)) {
    problems.push("Progress nudges use inngest.realtime.publish inside an existing step (each step costs an execution).");
  }
}

// Rule 20: Founder report (Day 20). The report is read as the calling user (RLS is the guard), server pages call getReport() and not our own API,
// and the score is read from the report, never recomputed in the UI. Comments and test files are ignored.
const REPORT_CODE_FILE = /^apps\/shipwright\/src\/(?:app\/api\/v1|lib\/report)\/.+\.tsx?$/;
const SERVER_PAGE_FILE = /^apps\/shipwright\/src\/app\/(?:.+\/)?(?:page|layout)\.tsx$/;
const SCORE_UI_FILE = /^(?:apps\/shipwright\/src\/components\/report|apps\/mobile\/src)\/.+\.tsx?$/;
// Day 11 swipe-triage demo (Issues tab), not the report. It scores its own local list on purpose.
const TRIAGE_DEMO_FILE = "apps/mobile/src/lib/triage-store.tsx";
const ADMIN_CLIENT = /\bcreateAdminClient\b|["'][^"']*supabase\/admin["']/;
const OWN_API_PATH = /\/api\/v1\b/;
const PRODUCTION_SCORE_CALL = /\bproductionScore\s*\(/;

if (!AUDIT_TEST_FILE.test(relative)) {
  const report = stripComments(text);
  if (REPORT_CODE_FILE.test(relative) && ADMIN_CLIENT.test(report)) {
    problems.push("The report is read as the calling user. RLS is the guard (Day 20).");
  }
  if (SERVER_PAGE_FILE.test(relative) && OWN_API_PATH.test(report)) {
    problems.push("Server components call getReport() directly, not our own API.");
  }
  if (SCORE_UI_FILE.test(relative) && relative !== TRIAGE_DEMO_FILE && PRODUCTION_SCORE_CALL.test(report)) {
    problems.push("The score comes from the report (scans.score). Don't recompute it in the UI.");
  }
}

if (SHARED_FILE.test(relative)) {
  const sharedDir = path.posix.dirname(relative);
  // Exactly one package is allowed: "zod". The report contract (ReportV1) is a Zod schema shared by web and phone,
  // and the phone has had zod since Day 12. Anything else (react, next, node:*, an SDK) still breaks the phone bundle.
  const staysInside = (spec) =>
    spec === "zod" ||
    (spec.startsWith(".") && `${path.posix.normalize(path.posix.join(sharedDir, spec))}/`.startsWith("packages/ai/src/shared/"));
  if ([...text.matchAll(IMPORT_SPECIFIER)].some((match) => !staysInside(match[1]))) {
    problems.push("shared must stay pure TypeScript (web, server and React Native).");
  }
}

// Rule 21: Billing (Day 21). One file talks to Stripe, the phone and the browser never touch it, and plans are checked at two database doors.
// Comments are ignored, and so are tests: they sign real webhook events and name the old calls in order to forbid them.
const STRIPE_HOME = "apps/shipwright/src/lib/billing/stripe.ts";
const SCRIPTS_DIR = /(^|\/)scripts\//;
const STRIPE_SDK_IMPORT = /(?<!\.)\b(?:from|import|require)\s*\(?\s*["'`]stripe(?:\/[^"'`]*)?["'`]/;
const ANY_STRIPE_IMPORT = /(?<!\.)\b(?:from|import|require)\s*\(?\s*["'`](?:stripe(?:\/[^"'`]*)?|@stripe\/[^"'`]*)["'`]/;
const STRIPE_ENV_NAME = /\b(?:[A-Z]+_PUBLIC_)?STRIPE_[A-Z0-9_]+\b/;
const USE_CLIENT = /^\s*["']use client["']/;
const UNGATED_RPC = /\brpc\s*(?:<[^()]*>)?\(\s*["'`](?:start_fix|queue_scan)["'`]/;

if (CODE_FILE.test(relative) && !AUDIT_TEST_FILE.test(relative)) {
  const code = stripComments(text);
  if (relative !== STRIPE_HOME && !SCRIPTS_DIR.test(relative) && STRIPE_SDK_IMPORT.test(code)) {
    problems.push("Only lib/billing/stripe.ts talks to Stripe (Day 21).");
  }
  if ((relative.startsWith("apps/mobile/") || USE_CLIENT.test(code)) && (ANY_STRIPE_IMPORT.test(code) || STRIPE_ENV_NAME.test(code))) {
    problems.push("The phone app never sells; the browser never holds keys.");
  }
  if (relative.startsWith("apps/shipwright/src/") && UNGATED_RPC.test(code)) {
    problems.push("Use the gated doors: gated_start_fix / gated_queue_scan (Day 21).");
  }
}

if (problems.length > 0) {
  process.stderr.write(`House rules broken in ${relative}:\n${problems.map((p) => `- ${p}`).join("\n")}\n`);
  process.exit(2);
}

process.exit(0);
