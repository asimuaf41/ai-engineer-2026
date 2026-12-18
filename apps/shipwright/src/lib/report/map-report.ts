// The ONE place where the database's snake_case JSON becomes the camelCase shape of ReportV1.
// Only keys are renamed (open_total → openTotal, ai_cost → aiCost); values such as area ids ("ai_cost") stay as they are.
// This file is pure (no server-only), so it is unit-tested with node --test. The result is still checked by ReportV1.parse.
function camelKey(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());
}

export function camelizeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelizeKeys);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [camelKey(key), camelizeKeys(inner)]));
  }
  return value;
}

export function mapReport(raw: unknown): unknown {
  return camelizeKeys(raw);
}
