// Reads the real Stripe events in tests/fixtures/stripe/ (cleaned by scripts/stripe-fixture.ts). For tests only.
import { readFileSync } from "node:fs";

export const FIXTURE_NAMES = ["subscription-created", "subscription-updated-cancel-at", "subscription-updated-cancel-at-period-end", "subscription-deleted"] as const;
export type FixtureName = (typeof FIXTURE_NAMES)[number];

export type FixtureSubscription = {
  id: string;
  status: string;
  cancel_at_period_end: boolean;
  cancel_at: number | null;
  metadata: Record<string, string>;
  items: { data: ({ current_period_end: number } & Record<string, unknown>)[] };
} & Record<string, unknown>;

export type FixtureEvent = { id: string; object: "event"; type: string; created: number; livemode: boolean; api_version: string; data: { object: FixtureSubscription } };

const fileOf = (name: FixtureName): URL => new URL(`../../../tests/fixtures/stripe/${name}.json`, import.meta.url);

export const fixtureText = (name: FixtureName): string => readFileSync(fileOf(name), "utf8");
// A fresh copy every time, so a test may change it.
export const fixture = (name: FixtureName): FixtureEvent => JSON.parse(fixtureText(name)) as FixtureEvent;
