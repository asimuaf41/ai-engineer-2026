// Small word-making helpers for the Overview. Pure, so they stay easy to read and to test.

// "▲ +23 since last audit". null (no earlier audit to compare with) is "First audit": never a made-up 0.
export function deltaLabel(delta: number | null): string {
  if (delta === null) return "First audit";
  if (delta === 0) return "No change since last audit";
  return `${delta > 0 ? "▲ +" : "▼ −"}${Math.abs(delta)} since last audit`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

// "23 Nov", in UTC so every phone prints the same day. "" when the date can't be read.
export function shortDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

// "src/app/api/notes/route.ts:4", or just the file, or "" when the report has no place for it.
export function placeLabel(item: { filePath: string | null; line: number | null }): string {
  if (!item.filePath) return "";
  return item.line === null ? item.filePath : `${item.filePath}:${item.line}`;
}
