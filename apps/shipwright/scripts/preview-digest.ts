// Renders the weekly digest email to HTML and text files so you can look at it in a browser. No database, no email sent.
// Usage: pnpm --filter shipwright preview:digest [output folder]   (default: the system temp folder)
// Two emails: the demo report (scores, a fix, the worst problem) and an app that was never audited ("Not checked yet", never 0).
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEMO_REPORT, SCORE_BAND_LABEL, scoreBand } from "@repo/ai/shared";
import { buildDigest } from "../src/lib/digest/digest-core.ts";
import { renderDigest } from "../src/lib/digest/render.ts";

const outDir = path.resolve(process.argv[2] ?? tmpdir());
const site = "http://localhost:3000";
const band = (score: number) => SCORE_BAND_LABEL[scoreBand(score)];
// "Now" = the day after the demo's newest audit, so the demo reads like a real Monday email.
const newest = DEMO_REPORT.trend.map((point) => new Date(point.at).getTime()).reduce((a, b) => Math.max(a, b), 0);
const now = new Date(newest + 24 * 60 * 60 * 1000);

const never = { ...DEMO_REPORT, score: { now: null, previous: null, first: null }, trend: [], open: [], openTotal: 0, fixed: [], lastAudit: null };

const cases = {
  "digest-demo": [{ id: "demo", name: DEMO_REPORT.app.name, href: `${site}/sample-report`, report: DEMO_REPORT }],
  "digest-never-audited": [{ id: "new", name: "Fresh App", href: `${site}/sample-report`, report: never }],
};

for (const [name, apps] of Object.entries(cases)) {
  const digest = buildDigest(apps, now, band);
  if (!digest) continue;
  const email = renderDigest({ digest, orgName: "Acme", orgHref: `${site}/o/acme`, unsubscribeUrl: `${site}/digest/unsubscribe?t=preview` });
  writeFileSync(path.join(outDir, `${name}.html`), email.html);
  writeFileSync(path.join(outDir, `${name}.txt`), `Subject: ${email.subject}\n\n${email.text}`);
  console.log(`${name}: "${email.subject}" -> ${path.join(outDir, `${name}.html`)}`);
}
