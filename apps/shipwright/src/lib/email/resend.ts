// The one place that talks to Resend (used by the weekly digest and the "payment failed" emails). Server only.
// Errors carry a status number, never an address or the content.
import "server-only";
import { Resend } from "resend";

// Resend's shared test sender: works without a verified domain, but only delivers to the Resend account's own address.
export const TEST_SENDER = "Shipwright <onboarding@resend.dev>";

// The email provider said no. `retry` = worth another try (rate limit or their server); otherwise retrying can't help.
export class EmailSendError extends Error {
  statusCode: number | null;
  retry: boolean;

  constructor(statusCode: number | null) {
    super(`The email provider refused an email (status ${statusCode ?? "unknown"})`);
    this.name = "EmailSendError";
    this.statusCode = statusCode;
    this.retry = statusCode === null || statusCode === 429 || statusCode >= 500;
  }
}

export type OutgoingEmail = { from: string; to: string; subject: string; html: string; text: string; headers?: Record<string, string> };

// The same key on a retry = Resend sends it once (24 h). Returns the provider's id.
export async function sendEmail(apiKey: string, email: OutgoingEmail, idempotencyKey: string): Promise<string> {
  const { data, error } = await new Resend(apiKey).emails.send(email, { idempotencyKey });
  // The same key with a different body: the first try already went out. It counts as sent.
  if (error?.name === "invalid_idempotent_request") return "sent-on-earlier-try";
  // The first try with this key is still running at the provider: retry later, it decides.
  if (error?.name === "concurrent_idempotent_requests") throw new EmailSendError(429);
  if (error || !data) throw new EmailSendError(error && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : null);
  return data.id;
}
