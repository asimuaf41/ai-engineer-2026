// Cleans a real Stripe event before it is saved as a test fixture (scripts/stripe-fixture.ts). Pure: tests load it.
// What goes: emails, names, phones, addresses, descriptions, free-text cancel comments, and every real object id.
// What stays exactly as Stripe sent it: status, dates, cancel fields, api_version, the shape.

// Keys whose value is about a person, or is free text someone typed.
const PERSONAL_KEY = /^(email|customer_email|receipt_email|name|customer_name|phone|customer_phone|address|customer_address|shipping|billing_details|customer_details|description|comment|client_secret|hosted_invoice_url|invoice_pdf|receipt_url|account_name|last4|fingerprint|presentment_details|presentment_currency)$/;
// Ids of things that exist in a real account. Price and product ids stay: they are the catalog, not a person.
// Checkout session ids have a mode in the middle (cs_test_...).
const REAL_ID = /\b(sub_sched|cs_test|cs_live|cus|sub|si|in|il|ii|pi|pm|ch|cs|evt|req|seti|acct|re|txn)_[A-Za-z0-9]{8,}\b/g;

export const FIXTURE_ORG_ID = "aaaaaaaa-0000-4000-8000-0000000000f1";
export const FIXTURE_APP_ID = "a0000000-0000-4000-8000-0000000000f1";

export function scrubEvent(event: Record<string, unknown>, name: string): Record<string, unknown> {
  // One fake id per real id, so two places that pointed at the same object still do.
  const ids = new Map<string, string>();
  const counts = new Map<string, number>();
  const fakeId = (real: string, prefix: string): string => {
    const known = ids.get(real);
    if (known) return known;
    const next = (counts.get(prefix) ?? 0) + 1;
    counts.set(prefix, next);
    // The event's own id carries the fixture's name, so two fixtures are two events in the inbox.
    const fake = prefix === "evt" ? `evt_fixture_${name}` : `${prefix}_fixture${next}`;
    ids.set(real, fake);
    return fake;
  };

  const walk = (value: unknown, key: string): unknown => {
    if (value === null || value === undefined) return value;
    if (PERSONAL_KEY.test(key)) return null;
    if (key === "org_id") return FIXTURE_ORG_ID;
    if (key === "app_id") return FIXTURE_APP_ID;
    if (key === "idempotency_key") return null;
    if (typeof value === "string") return value.replace(REAL_ID, (real, prefix: string) => fakeId(real, prefix));
    if (Array.isArray(value)) return value.map((entry) => walk(entry, key));
    if (typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
    return value;
  };

  return walk(event, "") as Record<string, unknown>;
}
