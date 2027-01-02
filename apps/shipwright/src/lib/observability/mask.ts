// The second safety net for traces (the first: audit and fix calls record no inputs or outputs at all). Replaces anything that
// looks like a key, a database password or an email address. Pure.
//
// It runs on the server, on text a stranger can type into the chat, so every step must stay fast on very long input:
// no pattern may retry a long run of text from each of its characters.
const PATTERNS: [RegExp, string][] = [
  // The password in a connection link (postgresql://user:password@host). Before the email pattern, which looks alike.
  [/\b([a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@]{0,256}:)[^\s/]{1,256}@/gi, "$1[secret]@"],
  [/\b(?:sk_live_|sk_test_|rk_live_|rk_test_|whsec_|sb_secret_|sbp_|github_pat_|gh[pousr]_|pk-lf-|sk-lf-|sk-)[A-Za-z0-9_-]{6,}/g, "[secret]"],
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/g, "[email]"],
];

// A JWT is three dot-separated parts, the first starting "eyJ". Checked part by part: one pattern for it gets very slow.
function maskJwts(run: string): string {
  const parts = run.split(".");
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    const at = part.indexOf("eyJ");
    if (at >= 0 && part.length - at >= 8 && (parts[i + 1]?.length ?? 0) >= 5 && parts[i + 2]) {
      out.push(`${part.slice(0, at)}[secret]`);
      i += 2;
    } else out.push(part);
  }
  return out.join(".");
}

const maskText = (text: string): string =>
  PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text.replace(/[A-Za-z0-9_.-]+/g, maskJwts));

export function mask(data: unknown): unknown {
  if (typeof data === "string") return maskText(data);
  if (Array.isArray(data)) return data.map(mask);
  if (typeof data === "object" && data !== null) return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, mask(value)]));
  return data;
}
