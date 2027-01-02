"use client";

// ⌘K / Ctrl+K: type to jump to any workspace, app or app section. The search button does the same without a keyboard.
import { Button } from "@repo/ui/components/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@repo/ui/components/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@repo/ui/components/dialog";
import { BuildingIcon, LayoutGridIcon, LoaderCircleIcon, PlusIcon, SearchIcon, UsersIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { APP_SECTIONS, appHref } from "@/lib/apps/sections";
import { matchWords } from "@/lib/match-words";
import type { MyOrg } from "@/lib/orgs";
import type { NavApp } from "./app-switcher";
import { NewWorkspaceDialog } from "./new-workspace-dialog";
import { SwitchingOverlay } from "./switching-overlay";

type Props = { slug: string; orgs: MyOrg[]; apps: NavApp[]; canManage: boolean };

export function QuickSwitcher({ slug, orgs, apps, canManage }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Set when "New workspace" is chosen: the focus then belongs to that dialog, not to the search button.
  const keepFocus = useRef(false);
  const router = useRouter();
  const [switching, startSwitching] = useTransition();
  const [target, setTarget] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey) || event.isComposing) return;
      // Stops the browser's own Ctrl+K (its address or search box).
      event.preventDefault();
      // Never on top of another dialog (New workspace, Disconnect): it would offer a second copy, or leave one half done.
      if (!open && document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      setOpen((current) => !current);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const change = (next: boolean) => {
    setOpen(next);
    if (!next) setSearch("");
  };
  const go = (href: string, workspace?: string) => {
    change(false);
    setTarget(workspace ?? null);
    startSwitching(() => router.push(href));
  };

  // Sections would be five rows per app, so they appear once something is typed.
  const sections = search.trim() ? APP_SECTIONS : APP_SECTIONS.slice(0, 1);

  return (
    <>
      <Button ref={buttonRef} type="button" variant="ghost" size="icon" aria-label="Search and switch" aria-keyshortcuts="Meta+K Control+K" title="Search and switch (⌘K or Ctrl+K)" onClick={() => change(true)}>
        {switching ? <LoaderCircleIcon aria-hidden className="animate-spin motion-reduce:animate-none" /> : <SearchIcon aria-hidden />}
      </Button>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent
          showCloseButton={false}
          className="top-1/3 translate-y-0 overflow-hidden rounded-xl! p-0"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!keepFocus.current) buttonRef.current?.focus();
            keepFocus.current = false;
          }}
        >
          <DialogTitle className="sr-only">Search and switch</DialogTitle>
          <DialogDescription className="sr-only">Type to jump to a workspace, an app or a section of an app.</DialogDescription>
          <Command filter={matchWords}>
            <CommandInput value={search} onValueChange={setSearch} placeholder="Jump to an app or workspace…" />
            <CommandList>
              <CommandEmpty>Nothing found.</CommandEmpty>
              {apps.length > 0 ? (
                <CommandGroup heading="Apps">
                  {apps.flatMap((app) =>
                    sections.map(({ id, label }) => (
                      <CommandItem key={`${app.id}-${id}`} value={`${app.name} ${label} ${app.repoFullName}`} onSelect={() => go(appHref(slug, app.id, id))}>
                        <span className="truncate">{app.name}</span>
                        {id === "overview" ? null : <span className="text-muted-foreground">· {label}</span>}
                      </CommandItem>
                    )),
                  )}
                </CommandGroup>
              ) : null}
              <CommandGroup heading="Workspaces">
                {orgs.map((org) => (
                  <CommandItem key={org.id} value={`workspace ${org.name} ${org.slug}`} onSelect={() => go(`/o/${org.slug}`, org.slug === slug ? undefined : org.name)}>
                    <BuildingIcon aria-hidden />
                    <span className="truncate">{org.name}</span>
                    {org.slug === slug ? <span className="ml-auto shrink-0 text-xs text-muted-foreground">Current</span> : null}
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandGroup heading="Actions">
                <CommandItem value="All apps" onSelect={() => go(`/o/${slug}`)}>
                  <LayoutGridIcon aria-hidden />
                  All apps
                </CommandItem>
                <CommandItem value="Team members invite" onSelect={() => go(`/o/${slug}/team`)}>
                  <UsersIcon aria-hidden />
                  Team
                </CommandItem>
                {canManage ? (
                  <CommandItem value="Add app connect repository" onSelect={() => go(`/o/${slug}/connect`)}>
                    <PlusIcon aria-hidden />
                    Add app
                  </CommandItem>
                ) : null}
                <CommandItem
                  value="New workspace create"
                  onSelect={() => {
                    keepFocus.current = true;
                    change(false);
                    setCreating(true);
                  }}
                >
                  <PlusIcon aria-hidden />
                  New workspace
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
      {switching && target ? <SwitchingOverlay name={target} /> : null}
      <NewWorkspaceDialog open={creating} onOpenChange={setCreating} returnFocusRef={buttonRef} />
    </>
  );
}
