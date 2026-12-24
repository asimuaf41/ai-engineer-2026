// The checks behind `scripts/expert-quote.ts` (Day 21, part F): a person at the keyboard quotes an Expert request. Pure, so tests load it.
// The database checks the same limits again (quote_cents 5000..2000000, note <= 2000); this makes the script say what is wrong first.
export const QUOTE_MIN_CENTS = 5_000; // $50
export const QUOTE_MAX_CENTS = 2_000_000; // $20,000
export const QUOTE_NOTE_MAX = 2000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type QuoteArgs = { requestId: string; cents: number; note: string };

// `usd` is what the person typed: "499", "499.50". Whole cents only, no "$", no commas: the safest reading of money.
export function parseQuoteArgs(argv: readonly string[]): { ok: true; value: QuoteArgs } | { ok: false; error: string } {
  const [requestId, usd, note = ""] = argv;
  if (!requestId || !UUID.test(requestId)) return { ok: false, error: 'Usage: expert:quote <requestId (uuid)> <usd, e.g. 499 or 499.50> "<note>"' };
  if (!usd || !/^\d{1,6}(?:\.\d{1,2})?$/.test(usd)) return { ok: false, error: `"${usd ?? ""}" is not an amount. Write dollars like 499 or 499.50 (no $, no commas).` };
  const cents = Math.round(Number(usd) * 100);
  if (cents < QUOTE_MIN_CENTS || cents > QUOTE_MAX_CENTS) return { ok: false, error: `A quote must be between $${QUOTE_MIN_CENTS / 100} and $${(QUOTE_MAX_CENTS / 100).toLocaleString("en-US")}.` };
  const trimmed = note.trim();
  if (trimmed.length === 0) return { ok: false, error: "Add a short note for the customer (what the price covers)." };
  if (trimmed.length > QUOTE_NOTE_MAX) return { ok: false, error: `The note is ${trimmed.length} characters; the limit is ${QUOTE_NOTE_MAX}.` };
  return { ok: true, value: { requestId: requestId.toLowerCase(), cents, note: trimmed } };
}
