// A date as the billing screens draw it. Pure, so the same function serves the server (fixed UTC: no hydration mismatch) and the
// browser (the person's own locale and time zone, once the page has loaded). Day 20 rule: dates drawn on server AND client use a fixed
// time zone for the first paint.
export const FIRST_PAINT = { locale: "en-US", timeZone: "UTC" } as const;

export function formatDate(iso: string, locale: string = FIRST_PAINT.locale, timeZone: string = FIRST_PAINT.timeZone): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "a date we couldn't read";
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(date);
  } catch {
    // An unknown locale or time zone from the browser: fall back to the first-paint form instead of showing nothing.
    return new Intl.DateTimeFormat(FIRST_PAINT.locale, { dateStyle: "medium", timeZone: FIRST_PAINT.timeZone }).format(date);
  }
}
