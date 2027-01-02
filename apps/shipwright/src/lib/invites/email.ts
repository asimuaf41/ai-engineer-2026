// The invite email. In development it is printed in the terminal and never sent. In production without a Resend key nothing is sent:
// the person who invited copies the link from the screen.
import "server-only";
import { env, isProduction } from "@/env";
import { cleanSubject, escapeHtml } from "@/lib/digest/render";
import { TEST_SENDER, sendEmail } from "@/lib/email/resend";

export type Delivery = "sent" | "printed" | "not_set_up" | "failed";

export async function sendInviteEmail(input: { to: string; orgName: string; link: string; key: string }): Promise<Delivery> {
  // Development only, so you can try an invite without email. The link is a secret: never log it in production.
  if (!isProduction()) {
    console.info(`[invite] development only, invite link: ${input.link}`);
    return "printed";
  }
  if (!env.RESEND_API_KEY) return "not_set_up";

  const subject = cleanSubject(`You're invited to ${input.orgName} on Shipwright`);
  const lines = [`You're invited to join ${input.orgName} on Shipwright.`, "Open this link and sign in with this email address. It works once, for 7 days."];
  try {
    await sendEmail(
      env.RESEND_API_KEY,
      {
        from: env.DIGEST_FROM ?? TEST_SENDER,
        to: input.to,
        subject,
        text: `${lines.join("\n")}\n\n${input.link}\n`,
        html: `${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}<p><a href="${escapeHtml(input.link)}">Accept the invite</a></p>`,
      },
      input.key,
    );
    return "sent";
  } catch (error) {
    // The name only: never the address or the link.
    console.warn(`[invite] email not sent: ${error instanceof Error ? error.name : "unknown"}`);
    return "failed";
  }
}
