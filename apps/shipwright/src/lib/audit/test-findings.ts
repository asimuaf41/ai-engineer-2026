// A finding for tests (merge and run-audit tests). Not used by the app.
import { fingerprint, type Finding } from "./schema.ts";

export function finding(over: Partial<Finding> = {}): Finding {
  const base: Finding = {
    rule_id: "auth.route_unprotected",
    area: "security",
    severity: "high",
    title: "A route works without signing in",
    summary: "Anyone can call this route without an account and read private data from it.",
    file_path: "src/app/api/notes/route.ts",
    line: 10,
    end_line: 10,
    symbol: "GET",
    fingerprint: "",
    detector: "agent",
    confidence: "medium",
    fix_hint: "Check the session first.",
    evidence: { summary: "Code quote", data: {} },
  };
  const merged = { ...base, ...over };
  return { ...merged, fingerprint: over.fingerprint ?? fingerprint({ ruleId: merged.rule_id, path: merged.file_path, symbol: merged.symbol }) };
}
