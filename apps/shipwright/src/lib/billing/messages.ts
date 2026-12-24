// Plain-English sentences for what can go wrong around money (Day 21, part F). One place, so every button says the same thing.
// Pure: tests load it. None of these blame the person or show a code.
import type { CheckoutError } from "./checkout-core.ts";

export const CHECKOUT_MESSAGE: Record<CheckoutError, string> = {
  bad_request: "Something is missing. Refresh the page and try again. You have not been charged.",
  not_found: "We couldn't find this app. Refresh the page and try again. You have not been charged.",
  admins_only: "Only owners and admins can buy a plan. Ask an admin to upgrade.",
  already_guardian: "This app already has Guardian. Use Manage billing to change it.",
  already_paid: "This one is already paid. Refresh the page to see it.",
  not_quoted: "This request has no price yet. We'll show a Pay button as soon as it is quoted.",
  price_missing: "This plan isn't available right now. You have not been charged. Please try again later.",
  payment_unavailable: "We couldn't reach our payment provider. You have not been charged. Please try again in a minute.",
};

export const NETWORK_MESSAGE_NO_MONEY = "We couldn't reach the server. Check your connection and try again.";
export const NETWORK_MESSAGE = "We couldn't reach the server. Check your connection and try again. You have not been charged.";

export const PORTAL_MESSAGE = {
  bad_request: "Something is missing. Refresh the page and try again.",
  admins_only: "Only owners and admins can manage billing.",
  no_customer: "There is no billing account for this workspace yet. It is created the first time you buy a plan.",
  portal_not_configured: "Billing management isn't switched on yet. Please contact us and we'll sort it out.",
  unavailable: "We couldn't open billing management. Nothing was changed. Please try again in a minute.",
} as const;

export const EXPERT_STATUS_LABEL = {
  new: "Waiting for a quote",
  quoted: "Quoted",
  accepted: "Paid, in progress",
  done: "Done",
  declined: "Declined",
} as const;
export type ExpertStatus = keyof typeof EXPERT_STATUS_LABEL;
