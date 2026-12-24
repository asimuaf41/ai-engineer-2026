// The ISO week of a moment, in UTC: "2026-W51". It names "this week's digest" in the database and in the idempotency keys, so a
// second run in the same week finds the first one. ISO weeks start on Monday, and week 1 is the week with the year's first Thursday,
// so 29 Dec 2025 is already "2026-W01" and 1 Jan 2027 is still "2026-W53".
export function isoWeek(date: Date): string {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = day.getUTCDay() || 7; // Monday 1 ... Sunday 7
  day.setUTCDate(day.getUTCDate() + 4 - weekday); // the Thursday of this week decides the year
  const year = day.getUTCFullYear();
  const week = Math.ceil(((day.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export const ISO_WEEK = /^[0-9]{4}-W[0-9]{2}$/;
