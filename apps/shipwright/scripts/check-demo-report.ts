// Proves the sample report still matches the ReportV1 contract (the API serves it to the web and the phone).
//   pnpm --filter shipwright check:demo-report
import { DEMO_REPORT, ReportV1 } from "@repo/ai/shared";

const result = ReportV1.safeParse(DEMO_REPORT);
if (!result.success) {
  console.error("DEMO_REPORT does not match ReportV1:");
  for (const issue of result.error.issues) console.error(`- ${issue.path.join(".") || "(root)"}: ${issue.message}`);
  process.exit(1);
}
// The dashboard says "these add up to what is missing from 100", so the demo must keep that promise.
const points = result.data.open.reduce((total, item) => total + item.points, 0);
if (result.data.score.now !== null && points !== 100 - result.data.score.now) {
  console.error(`DEMO_REPORT: open problems add up to ${points} points, but the gap to 100 is ${100 - result.data.score.now}.`);
  process.exit(1);
}
console.log(`DEMO_REPORT is a valid ReportV1 (${result.data.open.length} open, ${result.data.fixed.length} fixed, ${result.data.trend.length} trend points).`);
