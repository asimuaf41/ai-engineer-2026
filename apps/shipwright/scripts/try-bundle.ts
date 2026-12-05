// Scans the SANDBOX website for secret keys and prints what it found (first 12 characters only).
//
//   cd ~/dev/vibe-notes-sandbox/site && python3 -m http.server 4321     (another terminal)
//   pnpm --filter shipwright try:bundle
//
// A local dev script. It scans only SHIPWRIGHT_SANDBOX_SITE_URL, which must be on this computer, and refuses production. It never
// touches a database and never prints a full key.
import { env, isProduction } from "../src/env";
import { scanBundle } from "../src/lib/live/bundle-scan";
import { isLocalUrl } from "../src/lib/live/target-core";

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

async function main(): Promise<void> {
  if (isProduction()) fail("Refusing to run: this is a local dev script, and NODE_ENV is production.");
  const url = env.SHIPWRIGHT_SANDBOX_SITE_URL;
  if (!url) fail("SHIPWRIGHT_SANDBOX_SITE_URL is not set (for example http://127.0.0.1:4321).");
  if (!isLocalUrl(url)) fail("Refusing to run: the sandbox site must be on this computer.");

  const result = await scanBundle(url, { allowLocalOrigin: new URL(url).origin });
  console.log(`\nfiles=${result.files} bytes=${result.bytes} complete=${result.complete} keys=${result.keys.length}\n`);
  console.log("path | kind | role | preview");
  for (const key of result.keys) console.log(`${clean(key.path)} | ${key.kind} | ${key.role} | ${clean(key.preview)}`);
  console.log("");
}

main().catch((error: unknown) => {
  fail(`The scan stopped: ${error instanceof Error ? error.message : "unknown error"}.`);
});
