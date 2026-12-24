// Saves one real Stripe event from your TEST sandbox as a fixture, cleaned of personal data and real ids.
//
//   pnpm --filter shipwright stripe:fixture <evt_id> <name>
//   example: pnpm --filter shipwright stripe:fixture evt_1Abc... subscription-created
//
// It reads with `stripe events retrieve` (the same JSON a resend delivers, without sending anything again). It needs the Stripe CLI,
// logged in. It refuses a live-mode event. It only writes tests/fixtures/stripe/<name>.json.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { scrubEvent } from "../src/lib/billing/scrub-event";

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const [eventId = "", name = ""] = process.argv.slice(2);
if (!/^evt_[A-Za-z0-9]+$/.test(eventId) || !/^[a-z0-9-]+$/.test(name)) fail("Usage: stripe:fixture <evt_id> <name-in-kebab-case>");

const event = JSON.parse(execFileSync("stripe", ["events", "retrieve", eventId], { encoding: "utf8" })) as Record<string, unknown>;
if (event.object !== "event") fail("Stripe did not return an event for that id.");
if (event.livemode !== false) fail("That is a LIVE event. Fixtures come from the test sandbox only. Nothing was written.");

const folder = fileURLToPath(new URL("../tests/fixtures/stripe/", import.meta.url));
mkdirSync(folder, { recursive: true });
writeFileSync(`${folder}${name}.json`, `${JSON.stringify(scrubEvent(event, name), null, 2)}\n`);
console.log(`Wrote tests/fixtures/stripe/${name}.json`);
