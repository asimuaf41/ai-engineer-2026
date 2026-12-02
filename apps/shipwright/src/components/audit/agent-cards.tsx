"use client";

import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleSlashIcon } from "lucide-react";
import { useState } from "react";
import { AREAS, type Area } from "@/lib/audit/catalog";
import type { AuditAgentRow } from "@/lib/audit/view";
import { AREA_LABEL, announceFinished, type AgentStatus } from "@/lib/audit/view-model";

const BLURB: Record<Area, string> = {
  security: "Webhooks, sign-in checks, exposed keys",
  rls: "Who can read or change each table",
  performance: "Slow queries and missing indexes",
  ai_cost: "Runaway AI bills",
  supabase_config: "Email confirmation, passwords, redirect addresses",
};

function Mark({ status }: { status: AgentStatus }) {
  if (status === "succeeded") return <CircleCheckIcon aria-hidden className="size-5 shrink-0 text-success" />;
  if (status === "failed") return <CircleAlertIcon aria-hidden className="size-5 shrink-0 text-destructive" />;
  if (status === "skipped") return <CircleSlashIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />;
  if (status === "running") {
    // A calm pulse, not a spinner. With reduced motion it is a still dot.
    return (
      <span aria-hidden className="grid size-5 shrink-0 place-items-center">
        <span className="size-3 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
      </span>
    );
  }
  return <CircleDashedIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />;
}

function statusText(agent: AuditAgentRow, stopped: boolean): string {
  // The audit was cut off: a check that never finished is not "still checking".
  if (stopped && (agent.status === "queued" || agent.status === "running")) return "Stopped before it finished";
  switch (agent.status) {
    case "queued":
      return "Waiting";
    case "running":
      return "Checking your code…";
    case "succeeded":
      return agent.findingsCount === 0 ? "No findings" : `${agent.findingsCount} ${agent.findingsCount === 1 ? "finding" : "findings"}`;
    case "failed":
      return "Couldn't finish";
    case "skipped":
      return "Skipped";
  }
}

// The checks (one card per agent), each with its own state. The only client part is the polite announcement: when a check finishes between two
// refreshes of the page, a screen reader hears "Security check finished: 3 findings".
export function AgentCards({ agents, stopped = false }: { agents: AuditAgentRow[]; stopped?: boolean }) {
  const cards = AREAS.map((area) => agents.find((agent) => agent.agent === area) ?? { agent: area, status: "queued" as const, findingsCount: 0, error: null });
  const signature = cards.map((card) => `${card.agent}:${card.status}:${card.findingsCount}`).join("|");

  // "Adjusting state while rendering": compare with what we saw last time, and announce what changed (nothing on the first look).
  const statuses: Partial<Record<Area, AgentStatus>> = Object.fromEntries(cards.map((card) => [card.agent, card.status]));
  const [seen, setSeen] = useState({ signature, statuses });
  const [message, setMessage] = useState("");
  if (seen.signature !== signature) {
    setSeen({ signature, statuses });
    const text = announceFinished(seen.statuses, cards);
    if (text) setMessage(text);
  }

  return (
    <section aria-labelledby="agents-title" className="flex flex-col gap-3">
      <h2 id="agents-title" className="text-lg font-semibold">
        The checks
      </h2>
      <p aria-live="polite" className="sr-only">
        {message}
      </p>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {cards.map((card) => (
          <li key={card.agent} className="flex min-w-0 items-start gap-3 rounded-xl border bg-card p-4">
            <Mark status={stopped && (card.status === "queued" || card.status === "running") ? "skipped" : card.status} />
            <div className="min-w-0 flex-1">
              <h3 className="font-medium">{AREA_LABEL[card.agent]}</h3>
              <p className="text-sm text-muted-foreground">{statusText(card, stopped)}</p>
              {card.error ? <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{card.error}</p> : null}
              {!stopped && (card.status === "queued" || card.status === "running") ? <p className="mt-1 text-xs text-muted-foreground">{BLURB[card.agent]}</p> : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
