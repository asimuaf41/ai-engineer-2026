"use client";

import { Badge } from "@repo/ui/components/badge";
import { Button } from "@repo/ui/components/button";
import { Label } from "@repo/ui/components/label";
import { Textarea } from "@repo/ui/components/textarea";
import { LoaderCircleIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { BuyButton } from "@/components/billing/buy-button";
import { LocalDate } from "@/components/billing/local-date";
import type { CheckoutAction } from "@/components/billing/offer-cards";
import { EXPERT_MESSAGE_MAX, EXPERT_MESSAGE_MIN, validateExpertMessage } from "@/lib/audit/view-model";
import type { ExpertRequestResult } from "@/lib/billing/expert";
import { EXPERT_STATUS_LABEL, NETWORK_MESSAGE_NO_MONEY } from "@/lib/billing/messages";
import { canPayExpert, type ExpertRow, messagePreview } from "@/lib/billing/view-model";
import { formatUsdCents, planById } from "@/lib/pricing";

export type RequestExpertAction = (slug: string, appId: string, message: string) => Promise<ExpertRequestResult>;

const EXPERT = planById("expert");

// "Hire a senior dev": ask for a quote, see its status, pay when it is quoted. Only owners and admins can send and pay (the server checks).
export function ExpertPanel({ slug, appId, rows, canAct, loadFailed = false, request, checkout }: { slug: string; appId: string; rows: ExpertRow[]; canAct: boolean; loadFailed?: boolean; request: RequestExpertAction; checkout: CheckoutAction }) {
  const router = useRouter();
  const fieldId = useId();
  const hintId = useId();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();

  function send() {
    setSent(false);
    const checked = validateExpertMessage(text);
    if (!checked.ok) {
      setProblem(checked.error);
      return;
    }
    setProblem(null);
    startTransition(async () => {
      try {
        const result = await request(slug, appId, checked.message);
        if (result.ok) {
          setText("");
          setSent(true);
          router.refresh();
        } else {
          setProblem(result.message);
        }
      } catch {
        setProblem(NETWORK_MESSAGE_NO_MONEY);
      }
    });
  }

  return (
    <section id="expert" aria-labelledby="expert-title" className="flex scroll-mt-24 flex-col gap-4 rounded-xl border p-4 sm:p-6">
      <div>
        <h2 id="expert-title" className="text-lg font-semibold">
          Hire a senior dev
        </h2>
        <p className="text-sm text-muted-foreground">{EXPERT ? `${EXPERT.tagline} Quoted per project, from ${formatUsdCents(EXPERT.price.amount * 100)}.` : null}</p>
      </div>

      {canAct ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <Label htmlFor={fieldId}>What do you need help with?</Label>
          <Textarea id={fieldId} value={text} onChange={(event) => setText(event.target.value)} rows={4} maxLength={EXPERT_MESSAGE_MAX + 200} aria-describedby={hintId} aria-invalid={problem ? true : undefined} placeholder="For example: our sign-in lets any user read other people's notes. Can you fix it?" />
          <p id={hintId} className="text-xs text-muted-foreground">
            {EXPERT_MESSAGE_MIN} to {EXPERT_MESSAGE_MAX} characters. We reply here with a price. You pay only if you accept it.
          </p>
          {problem ? (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          ) : null}
          {sent ? (
            <p role="status" className="text-sm">
              Request sent. The quote will show up in the list below.
            </p>
          ) : null}
          <div>
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? <LoaderCircleIcon aria-hidden className="animate-spin motion-reduce:animate-none" /> : null}
              {pending ? "Sending…" : "Send request"}
            </Button>
          </div>
        </form>
      ) : (
        <p className="rounded-md bg-muted p-3 text-sm">Ask an admin to request a quote.</p>
      )}

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Your requests</h3>
        {loadFailed ? (
          <p role="alert" className="text-sm text-destructive">
            We couldn&apos;t load your requests. Refresh the page to try again.
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No requests yet.</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-col gap-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={row.status === "quoted" ? "default" : "secondary"}>{EXPERT_STATUS_LABEL[row.status]}</Badge>
                  <span className="text-xs text-muted-foreground">
                    Sent <LocalDate iso={row.createdAt} />
                  </span>
                </div>
                <p className="text-sm">{messagePreview(row.message)}</p>
                {row.quoteCents !== null ? (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="text-sm">
                      <p className="font-medium">Quote: {formatUsdCents(row.quoteCents)}</p>
                      {row.quoteNote ? <p className="text-muted-foreground">{row.quoteNote}</p> : null}
                      {row.paidAt ? (
                        <p className="text-muted-foreground">
                          Paid <LocalDate iso={row.paidAt} />
                        </p>
                      ) : null}
                    </div>
                    {canAct && canPayExpert(row) ? <BuyButton label={`Pay ${formatUsdCents(row.quoteCents)}`} action={() => checkout({ appId, item: "expert", requestId: row.id })} /> : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
