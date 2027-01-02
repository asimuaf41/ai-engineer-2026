"use client";

// The workspace menu in the top bar: jump between my workspaces, or make a new one.
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui/components/dropdown-menu";
import { CheckIcon, ChevronsUpDownIcon, LoaderCircleIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import type { MyOrg } from "@/lib/orgs";
import { NewWorkspaceDialog } from "./new-workspace-dialog";
import { SwitchingOverlay } from "./switching-overlay";

export function OrgSwitcher({ currentSlug, orgs }: { currentSlug: string; orgs: MyOrg[] }) {
  const current = orgs.find((org) => org.slug === currentSlug);
  const [creating, setCreating] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  // Going to another workspace takes a moment (it is read from the database), so say so until the new page is there.
  const [switching, startSwitching] = useTransition();
  const [target, setTarget] = useState<MyOrg | null>(null);
  const switchTo = (org: MyOrg) => {
    setTarget(org);
    startSwitching(() => router.push(`/o/${org.slug}`));
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={triggerRef}
          aria-label={`Workspace menu. Current: ${current?.name ?? "unknown"}`}
          className="flex min-h-10 min-w-0 items-center gap-1 rounded-md px-1 text-sm sm:gap-1.5 sm:px-2 font-medium outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="truncate">{(switching ? target?.name : current?.name) ?? "Workspace"}</span>
          {switching ? (
            <LoaderCircleIcon aria-hidden className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
          ) : (
            <ChevronsUpDownIcon aria-hidden className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Switch workspace</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {orgs.map((org) => (
            <DropdownMenuItem key={org.id} asChild>
              <Link
                href={`/o/${org.slug}`}
                aria-current={org.slug === currentSlug ? "true" : undefined}
                className="flex items-center justify-between gap-2"
                // Only for a plain click: opening in a new tab works as a normal link.
                onNavigate={(event) => {
                  if (org.slug === currentSlug) return;
                  event.preventDefault();
                  switchTo(org);
                }}
              >
                <span className="truncate">{org.name}</span>
                {org.slug === currentSlug ? <CheckIcon aria-hidden className="size-4 shrink-0" /> : null}
              </Link>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setCreating(true)}>
            <PlusIcon aria-hidden className="size-4" />
            New workspace
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {switching && target ? <SwitchingOverlay name={target.name} /> : null}
      <NewWorkspaceDialog open={creating} onOpenChange={setCreating} returnFocusRef={triggerRef} />
    </>
  );
}
