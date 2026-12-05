// Looks for SECRET keys in the JavaScript a site sends to every visitor (Day 17), including files that are only loaded later.
// Only two things are reported: a JWT whose role is "service_role", and an "sb_secret_" key. Public keys (anon, publishable) are fine.
// A full key never leaves the function that finds it: results carry the first 12 characters only.
import { jwtRole } from "./jwt.ts";
import { SafeFetchError, safeRequest, type SafeFetchOptions } from "./safe-fetch.ts";

export const SCAN_LIMITS = { files: 60, totalBytes: 15 * 1024 * 1024, fileBytes: 3 * 1024 * 1024, requestMs: 8_000, depth: 3, runMs: 40_000 } as const;

export type LeakedKey = { path: string; kind: "jwt" | "sb_secret"; role: "service_role" | "sb_secret"; preview: string };
// complete = false: something was not looked at (a limit, or a script that would not load), so "nothing found" proves nothing.
export type BundleScan = { files: number; bytes: number; keys: LeakedKey[]; complete: boolean };

export type ScanOptions = {
  allowLocalOrigin?: string | undefined;
  get?: (url: string, options: SafeFetchOptions) => Promise<{ text: string; url: string }>;
  limits?: Partial<Record<keyof typeof SCAN_LIMITS, number>>;
  now?: () => number;
};

// Every pattern here is LINEAR: the text comes from a stranger's server, and a pattern that backtracks could freeze ours (no timeout can
// interrupt a running regex). So JWTs are found as runs of token characters, split at the dots, never with one big expression.
const TOKEN_RUN = /[A-Za-z0-9_.-]{20,}/g;
function jwtsIn(text: string): string[] {
  const found: string[] = [];
  for (const [run] of text.matchAll(TOKEN_RUN)) {
    const parts = run.split(".");
    for (let i = 0; i + 2 < parts.length; i += 1) {
      const start = (parts[i] as string).indexOf("eyJ");
      if (start === -1) continue;
      const [header, payload, signature] = [(parts[i] as string).slice(start), parts[i + 1] as string, parts[i + 2] as string];
      if (header.length >= 8 && payload.startsWith("eyJ") && payload.length >= 8 && signature.length >= 5) found.push(`${header}.${payload}.${signature}`);
    }
  }
  return found;
}
const SECRET = /sb_secret_[A-Za-z0-9_-]{10,}/g;
const preview = (key: string) => `${key.slice(0, 12)}…`;

export function findKeys(text: string, path: string): LeakedKey[] {
  const found = new Map<string, LeakedKey>(); // keyed by the whole key, in memory only, so one key in one file is reported once
  for (const token of jwtsIn(text)) {
    if (jwtRole(token) === "service_role") found.set(token, { path, kind: "jwt", role: "service_role", preview: preview(token) });
  }
  for (const [key] of text.matchAll(SECRET)) found.set(key, { path, kind: "sb_secret", role: "sb_secret", preview: preview(key) });
  return [...found.values()];
}

// A whole tag, never longer than 1,000 characters and never across another "<": linear even on hostile HTML.
const TAG = /<(script|link)\b[^<>]{0,1000}>/gi;
const attribute = (tag: string, name: "src" | "href"): string | null => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return match ? ((match[1] ?? match[2] ?? match[3]) as string) : null;
};
const JS_REFERENCE = /["'`]((?:\.{1,2}\/|\/)?[A-Za-z0-9_@~\-./[\]()]{1,200}?\.m?js)(?:\?[^"'`\s]{0,100})?["'`]/g;

const sameOrigin = (reference: string, base: string, origin: string): string | null => {
  try {
    const url = new URL(reference.replace(/&amp;/g, "&"), base);
    return url.origin === origin ? url.href : null;
  } catch {
    return null;
  }
};

// The scripts a page names (<script src> and modulepreload). `elsewhere` counts the ones served from another origin: we don't fetch those.
function scriptsOfHtml(html: string, base: string, origin: string): { own: string[]; elsewhere: number } {
  const own: string[] = [];
  let elsewhere = 0;
  for (const [tag, name] of html.matchAll(TAG)) {
    const isScript = (name as string).toLowerCase() === "script";
    if (!isScript && !/\srel\s*=\s*["']?modulepreload/i.test(tag)) continue;
    const reference = attribute(tag, isScript ? "src" : "href");
    if (!reference) continue;
    const url = sameOrigin(reference, base, origin);
    if (url) own.push(url);
    else elsewhere += 1;
  }
  return { own, elsewhere };
}

// Quoted ".js" paths inside a script: this is how lazy chunks are named.
function referencesOfScript(code: string, base: string, origin: string): string[] {
  const urls: string[] = [];
  for (const match of code.matchAll(JS_REFERENCE)) {
    const reference = match[1] as string;
    // Next.js writes "static/chunks/x.js", which lives under /_next/.
    const target = reference.startsWith("static/") && base.includes("/_next/") ? `/_next/${reference}` : reference;
    const url = sameOrigin(target, base, origin);
    if (url) urls.push(url);
  }
  return urls;
}

const pathOf = (url: string) => new URL(url).pathname; // never the query string

// Throws SafeFetchError when the page itself cannot be loaded. Everything after that is "scan what we can, and say if it was not all".
export async function scanBundle(siteUrl: string, options: ScanOptions = {}): Promise<BundleScan> {
  const limits = { ...SCAN_LIMITS, ...options.limits };
  const get = options.get ?? safeRequest;
  const now = options.now ?? Date.now;
  const started = now();
  const request = (url: string, maxBytes: number) =>
    get(url, { maxBytes, timeoutMs: Math.max(1, Math.min(limits.requestMs, limits.runMs - (now() - started))), allowLocalOrigin: options.allowLocalOrigin });

  const page = await request(siteUrl, limits.fileBytes);
  const origin = new URL(page.url).origin;
  let files = 1;
  let bytes = Buffer.byteLength(page.text);
  let complete = true;
  const keys: LeakedKey[] = findKeys(page.text, pathOf(page.url)); // inline scripts

  const seen = new Set<string>([page.url]);
  // declared = named by the page itself (it must load); the others are guesses from quoted strings.
  const queue: { url: string; depth: number; declared: boolean }[] = [];
  const enqueue = (url: string, depth: number, declared: boolean) => {
    if (seen.has(url)) return;
    seen.add(url);
    if (depth > limits.depth) complete = false;
    else queue.push({ url, depth, declared });
  };
  const declared = scriptsOfHtml(page.text, page.url, origin);
  // A page whose code all comes from somewhere else (a CDN): we have seen none of it. (A site's own scripts plus an analytics tag is normal.)
  if (declared.own.length === 0 && declared.elsewhere > 0) complete = false;
  for (const url of declared.own) enqueue(url, 1, true);
  for (const url of referencesOfScript(page.text, page.url, origin)) enqueue(url, 1, false);

  for (let next = queue.shift(); next; next = queue.shift()) {
    const room = limits.totalBytes - bytes;
    if (files >= limits.files || room <= 0 || now() - started >= limits.runMs) {
      complete = false;
      break;
    }
    let script: { text: string; url: string };
    try {
      script = await request(next.url, Math.min(limits.fileBytes, room));
    } catch (error) {
      // A quoted ".js" word that is not a file ("404") is normal. Anything else means we did not see part of the site.
      const guessedMiss = !next.declared && error instanceof SafeFetchError && error.reason === "status" && (error.status === 404 || error.status === 403);
      if (!guessedMiss) complete = false;
      continue;
    }
    files += 1;
    bytes += Buffer.byteLength(script.text);
    keys.push(...findKeys(script.text, pathOf(script.url)));
    for (const url of referencesOfScript(script.text, script.url, origin)) enqueue(url, next.depth + 1, false);
  }
  return { files, bytes, keys, complete };
}
