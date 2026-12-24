// Makes sure the products and prices in src/lib/billing/catalog.ts exist in Stripe, and prints their ids.
//
//   pnpm --filter shipwright stripe:setup
//
// Safe to run twice: it looks each price up by its lookup_key first and only creates what is missing, so the second run says "0 created".
// It never changes or deletes anything that exists (a Stripe price can't be edited). If a price exists with another amount, it stops and says so.
// It refuses to run with anything but a TEST key (sk_test_ or rk_test_), before it talks to Stripe at all.
import { CATALOG, CATALOG_ITEMS, PRODUCTS } from "../src/lib/billing/catalog";
import { printSupabaseHost } from "../src/lib/env-host";

printSupabaseHost("not used by this script");

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const isMissing = (error: unknown): boolean => typeof error === "object" && error !== null && "code" in error && error.code === "resource_missing";

async function main(): Promise<void> {
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  if (!key) fail("STRIPE_SECRET_KEY is not set. Put a TEST key (sk_test_...) in apps/shipwright/.env.local.");
  if (key.startsWith("sk_live_") || key.startsWith("rk_live_")) fail("This is a LIVE Stripe key. This script only runs with a test key (sk_test_...). Nothing was changed.");
  if (!key.startsWith("sk_test_") && !key.startsWith("rk_test_")) fail("STRIPE_SECRET_KEY is not a test key (it must start with sk_test_). Nothing was changed.");

  // Loaded only now, so a bad key above never reaches the Stripe client.
  const { getStripe } = await import("../src/lib/billing/stripe");
  const stripe = getStripe();
  let created = 0;

  // 1. Products, by a fixed id.
  for (const product of Object.values(PRODUCTS)) {
    try {
      await stripe.products.retrieve(product.id);
      console.log(`product  ${product.id}  found`);
    } catch (error) {
      if (!isMissing(error)) throw error;
      await stripe.products.create({ id: product.id, name: product.name });
      created += 1;
      console.log(`product  ${product.id}  created`);
    }
  }

  // 2. Prices, by lookup key.
  for (const item of CATALOG_ITEMS) {
    const entry = CATALOG[item];
    // Inactive prices count too: a lookup key can't be reused while an old price still holds it.
    const found = await stripe.prices.list({ lookup_keys: [entry.lookupKey], limit: 1 });
    const existing = found.data[0];

    if (existing) {
      const productId = typeof existing.product === "string" ? existing.product : existing.product.id;
      const problems: string[] = [];
      if (!existing.active) problems.push("it is archived");
      if (existing.unit_amount !== entry.unitAmountCents) problems.push(`amount is ${existing.unit_amount}, catalog says ${entry.unitAmountCents}`);
      if (existing.currency !== entry.currency) problems.push(`currency is ${existing.currency}, catalog says ${entry.currency}`);
      if ((existing.recurring?.interval ?? null) !== entry.interval) problems.push(`interval is ${existing.recurring?.interval ?? "one-time"}, catalog says ${entry.interval ?? "one-time"}`);
      if (productId !== PRODUCTS[entry.product].id) problems.push(`product is ${productId}, catalog says ${PRODUCTS[entry.product].id}`);
      if (problems.length > 0) {
        fail(`Price ${entry.lookupKey} (${existing.id}) does not match the catalog: ${problems.join("; ")}.\nA Stripe price can't be edited. Use a new key (for example ${entry.lookupKey.replace(/_v\d+$/, "_v2")}) in catalog.ts and run this again.`);
      }
      console.log(`price    ${entry.lookupKey}  ${existing.id}  found`);
      continue;
    }

    const price = await stripe.prices.create(
      {
        product: PRODUCTS[entry.product].id,
        currency: entry.currency,
        unit_amount: entry.unitAmountCents,
        lookup_key: entry.lookupKey,
        ...(entry.interval ? { recurring: { interval: entry.interval } } : {}),
      },
      // Two runs at the same moment can't make two prices.
      { idempotencyKey: `shipwright-setup-${entry.lookupKey}` },
    );
    created += 1;
    console.log(`price    ${entry.lookupKey}  ${price.id}  created`);
  }

  console.log(`\n${created} created.`);
}

main().catch((error: unknown) => {
  // The error name only: Stripe's message can include request details.
  console.error(`\nstripe-setup failed: ${error instanceof Error ? error.name : "unknown error"}\n`);
  process.exit(1);
});
