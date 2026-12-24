"use server";

// "Buy" for one app. A Server Action is a public endpoint, so everything is checked again here: who the person is, that they are an
// owner or admin of the app's workspace, and the input. The browser sends WHAT to buy and for WHICH app, never an amount.
// Logs carry ids and error names only: no emails, no keys.
import { requireUser } from "@/lib/auth";
import { getAppBilling } from "@/lib/billing/billing";
import { CATALOG } from "@/lib/billing/catalog";
import {
  buildSessionParams,
  CheckoutInput,
  type CheckoutLine,
  type CheckoutResult,
  createPriceCache,
  expertAmount,
  type ExpertRow,
  idempotencyKey,
} from "@/lib/billing/checkout-core";
import { getStripe, stripeErrorName } from "@/lib/billing/stripe";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { SITE } from "@/lib/site";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

// Looking a price up is a network call and prices hardly ever change: keep the id for 5 minutes (per server process).
const prices = createPriceCache();

const one = <T>(value: T | T[] | null | undefined): T | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null));
const isAdmin = (role: string) => (ADMIN_ROLES as readonly string[]).includes(role);

export async function startCheckout(input: CheckoutInput): Promise<CheckoutResult> {
  const parsed = CheckoutInput.safeParse(input);
  if (!parsed.success) return { error: "bad_request" };
  const { appId, item, requestId } = parsed.data;

  const user = await requireUser();
  const supabase = await createClient();

  // The app is read AS THE PERSON (row security): an app of another workspace looks exactly like an app that doesn't exist.
  const { data: app, error: appError } = await supabase.from("apps").select("id, org_id, orgs!inner(slug)").eq("id", appId).maybeSingle();
  if (appError) {
    console.warn(`[billing] could not read the app: code=${appError.code}`);
    return { error: "payment_unavailable" };
  }
  const slug = one(app?.orgs)?.slug;
  if (!app || !slug) return { error: "not_found" };

  const { role } = await requireOrg(slug);
  if (!isAdmin(role)) return { error: "admins_only" };
  const orgId = app.org_id;

  if (item !== "expert") {
    let billing;
    try {
      billing = await getAppBilling(supabase, appId);
    } catch (error) {
      console.warn(`[billing] could not read the plan: ${stripeErrorName(error)}`);
      return { error: "payment_unavailable" };
    }
    if (billing?.guardian) return { error: "already_guardian" };
    // A disputed pack counts as bought: nobody pays twice while the bank decides.
    if (item === "fix_pack" && (billing?.fixPack || billing?.fixPackDisputed)) return { error: "already_paid" };
  }

  const admin = createAdminClient();

  // Expert: the amount is the quote in OUR database, read now. Anything the browser might send about money is ignored.
  let expertCents: number | null = null;
  if (item === "expert") {
    const { data, error } = await admin
      .from("expert_requests")
      .select("org_id, app_id, status, quote_cents, paid_at")
      .eq("id", requestId ?? "")
      .eq("org_id", orgId)
      .maybeSingle();
    if (error) {
      console.warn(`[billing] could not read the expert request: code=${error.code}`);
      return { error: "payment_unavailable" };
    }
    const checked = expertAmount(data satisfies ExpertRow | null, { orgId, appId });
    if ("error" in checked) return checked;
    expertCents = checked.cents;
  }

  const stripe = getStripe();

  try {
    // One Stripe customer per workspace.
    const known = await admin.from("billing_customers").select("customer_ref").eq("org_id", orgId).maybeSingle();
    if (known.error) {
      console.warn(`[billing] could not read the customer: code=${known.error.code}`);
      return { error: "payment_unavailable" };
    }
    let customerRef = known.data?.customer_ref ?? null;
    if (!customerRef) {
      const customer = await stripe.customers.create({ ...(user.email ? { email: user.email } : {}), metadata: { org_id: orgId } });
      // Two clicks at once can both create a customer. The database keeps the first one saved and returns THAT ref: use it, not ours.
      const saved = await admin.schema("server").rpc("save_billing_customer", { p_org_id: orgId, p_provider: "stripe", p_customer_ref: customer.id });
      if (saved.error || !saved.data) {
        console.warn(`[billing] could not save the customer: code=${saved.error?.code ?? "empty"}`);
        return { error: "payment_unavailable" };
      }
      customerRef = saved.data;
    }

    let line: CheckoutLine;
    if (item === "expert") {
      if (expertCents === null) return { error: "not_quoted" };
      line = { price_data: { currency: "usd", unit_amount: expertCents, product_data: { name: "Shipwright Expert" } }, quantity: 1 };
    } else {
      const lookupKey = CATALOG[item].lookupKey;
      const priceId = await prices.get(lookupKey, async () => {
        const found = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
        return found.data[0]?.id ?? null;
      });
      if (!priceId) {
        console.error(`[billing] Stripe has no price with lookup key ${lookupKey}. Run: pnpm --filter shipwright stripe:setup (scripts/stripe-setup.ts)`);
        return { error: "price_missing" };
      }
      line = { price: priceId, quantity: 1 };
    }

    const session = await stripe.checkout.sessions.create(
      buildSessionParams({ item, orgId, appId, slug, requestId, customerRef, line, origin: SITE.url }),
      { idempotencyKey: idempotencyKey({ userId: user.id, appId, item, requestId, nowMs: Date.now() }) },
    );
    if (!session.url) {
      console.warn(`[billing] Stripe made a session without a url: orgId=${orgId} appId=${appId} item=${item} sessionId=${session.id}`);
      return { error: "payment_unavailable" };
    }
    console.info(`[billing] checkout started: orgId=${orgId} appId=${appId} item=${item} sessionId=${session.id}`);
    return { url: session.url };
  } catch (error) {
    console.warn(`[billing] Stripe is not available: orgId=${orgId} appId=${appId} item=${item} error=${stripeErrorName(error)}`);
    return { error: "payment_unavailable" };
  }
}
