// Which database are we talking to? (Day 21: the app used the hosted project while the new migration was only on the local one.)
// The app and the scripts print the HOST at start. Never a key, a path or a user name. Pure: tests load it.

const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]", "0.0.0.0"]);

// "127.0.0.1:54321" or "abcd.supabase.co". null = no URL, or not a URL.
export function supabaseHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

export function hostLine(url: string | undefined, note?: string): string {
  const host = supabaseHost(url);
  const what = host ? `${host} (${LOCAL.has(host.replace(/:\d+$/, "")) ? "local" : "hosted"})` : "not set or not a URL";
  return `[env] Supabase host: ${what}${note ? `, ${note}` : ""}`;
}

export const printSupabaseHost = (note?: string): void => console.log(hostLine(process.env.NEXT_PUBLIC_SUPABASE_URL, note));

// The value of NEXT_PUBLIC_SUPABASE_URL as written in a settings file's text. Only that one line is looked at. The last one wins, as in Node.
export function urlInSettingsText(text: string): string | undefined {
  let found: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?NEXT_PUBLIC_SUPABASE_URL\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const raw = match[1] ?? "";
    const quoted = /^(["'])(.*)\1/.exec(raw);
    found = quoted ? quoted[2] : raw.replace(/\s+#.*$/, "");
  }
  return found || undefined;
}

export type HostCheck = { ok: true; host: string } | { ok: false; message: string };

// `used`: what the process will really connect to. `fileText`: the settings file that is meant to decide it.
export function checkSupabaseHost(used: string | undefined, fileText: string): HostCheck {
  const listed = supabaseHost(urlInSettingsText(fileText));
  const actual = supabaseHost(used);
  if (!listed) return { ok: false, message: "The settings file has no valid NEXT_PUBLIC_SUPABASE_URL." };
  if (!actual) return { ok: false, message: `The process has no Supabase URL, but the file lists ${listed}.` };
  if (actual !== listed) return { ok: false, message: `The process uses ${actual}, but the file lists ${listed}. A variable set in your shell wins over the file.` };
  return { ok: true, host: actual };
}
