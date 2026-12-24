"use client";

import { Badge } from "@repo/ui/components/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@repo/ui/components/card";
import { SegmentedControl } from "@repo/ui/motion/segmented-control";
import { useState } from "react";
import { BuyButton } from "@/components/billing/buy-button";
import type { CheckoutInput, CheckoutResult } from "@/lib/billing/checkout-core";
import { FIX_PACK_DAYS, formatUsd, planById } from "@/lib/pricing";

export type CheckoutAction = (input: CheckoutInput) => Promise<CheckoutResult>;

const FIX_PACK = planById("fix_pack");
const GUARDIAN = planById("guardian");

type OfferProps = { appId: string; checkout: CheckoutAction; tagline?: string; headingLevel?: "h2" | "h3"; emphasized?: boolean };

// Both cards read their words and prices from src/lib/pricing.ts: no number is typed here.
export function FixPackOffer({ appId, checkout, tagline, headingLevel: Heading = "h3" }: OfferProps) {
  if (!FIX_PACK) return null;
  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle>
          <Heading>{FIX_PACK.name}</Heading>
        </CardTitle>
        <CardDescription>{tagline ?? `Just this app, ${FIX_PACK_DAYS} days.`}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-4">
        <p className="text-2xl font-semibold">
          {formatUsd(FIX_PACK.price.amount)} <span className="text-sm font-normal text-muted-foreground">once</span>
        </p>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
          {FIX_PACK.features.map((feature) => (
            <li key={feature}>{feature}</li>
          ))}
        </ul>
        <div className="mt-auto">
          <BuyButton label={`Buy Fix Pack, ${formatUsd(FIX_PACK.price.amount)}`} action={() => checkout({ appId, item: "fix_pack" })} />
        </div>
      </CardContent>
    </Card>
  );
}

export function GuardianOffer({ appId, checkout, tagline, headingLevel: Heading = "h3", emphasized = true }: OfferProps) {
  const [interval, setPeriod] = useState<"month" | "year">("month");
  if (!GUARDIAN) return null;
  const yearly = GUARDIAN.yearlyAmount ?? GUARDIAN.price.amount * 10;
  const price = interval === "month" ? `${formatUsd(GUARDIAN.price.amount)}` : `${formatUsd(yearly)}`;
  return (
    <Card className={emphasized ? "h-full ring-2 ring-brand" : "h-full"}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Heading>{GUARDIAN.name}</Heading>
          {emphasized ? <Badge>Recommended</Badge> : null}
        </CardTitle>
        <CardDescription>{tagline ?? "Keep it safe every month."}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-4">
        <SegmentedControl
          aria-label="Billing period"
          value={interval}
          onValueChange={setPeriod}
          options={[
            { value: "month", label: `${formatUsd(GUARDIAN.price.amount)}/mo` },
            { value: "year", label: `${formatUsd(yearly)}/yr` },
          ]}
        />
        <p className="text-2xl font-semibold" aria-live="polite">
          {price} <span className="text-sm font-normal text-muted-foreground">{interval === "month" ? "per month" : "per year"}</span>
        </p>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
          {GUARDIAN.features.map((feature) => (
            <li key={feature}>{feature}</li>
          ))}
        </ul>
        <div className="mt-auto">
          <BuyButton label={`Start Guardian, ${price}`} action={() => checkout({ appId, item: interval === "month" ? "guardian_month" : "guardian_year" })} />
        </div>
      </CardContent>
    </Card>
  );
}
