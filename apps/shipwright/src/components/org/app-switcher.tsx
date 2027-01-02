"use client";

// The second crumb of the top bar: which app is selected, and a menu to switch. Switching keeps the page you are on (a section, or Connections).
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui/components/dropdown-menu";
import { CheckIcon, ChevronsUpDownIcon, LayoutGridIcon, LoaderCircleIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { appHref, parseAppPath, selectedAppId } from "@/lib/apps/sections";
import { connectHrefs } from "@/lib/connect/links";

export type NavApp = { id: string; name: string; repoFullName: string };

export function AppSwitcher({ slug, apps, canManage }: { slug: string; apps: NavApp[]; canManage: boolean }) {
  const pathname = usePathname();
  const at = parseAppPath(pathname);
  const appId = selectedAppId(pathname, useSearchParams().get("app"));
  const router = useRouter();
  const [switching, startSwitching] = useTransition();
  const current = apps.find((app) => app.id === appId);
  // Only where an app is selected: the app list and "Add app" have nothing to show here.
  if (!current) return null;

  return (
    <>
      <span aria-hidden className="text-muted-foreground">
        /
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`App menu. Current: ${current.name}`}
          title={current.repoFullName}
          className="flex min-h-10 min-w-0 items-center gap-1 rounded-md px-1 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 sm:gap-1.5 sm:px-2"
        >
          <span className="truncate">{current.name}</span>
          {switching ? (
            <LoaderCircleIcon aria-hidden className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
          ) : (
            <ChevronsUpDownIcon aria-hidden className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Switch app</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {apps.map((app) => {
            const href = at ? appHref(slug, app.id, at.section) : connectHrefs(slug, app.id).page;
            return (
              <DropdownMenuItem key={app.id} asChild>
                <Link
                  href={href}
                  aria-current={app.id === current.id ? "true" : undefined}
                  className="flex items-center justify-between gap-2"
                  // Only for a plain click: opening in a new tab works as a normal link.
                  onNavigate={(event) => {
                    event.preventDefault();
                    startSwitching(() => router.push(href));
                  }}
                >
                  <span className="min-w-0">
                    <span className="block truncate">{app.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{app.repoFullName}</span>
                  </span>
                  {app.id === current.id ? <CheckIcon aria-hidden className="size-4 shrink-0" /> : null}
                </Link>
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href={`/o/${slug}`}>
              <LayoutGridIcon aria-hidden className="size-4" />
              All apps
            </Link>
          </DropdownMenuItem>
          {canManage ? (
            <DropdownMenuItem asChild>
              <Link href={`/o/${slug}/connect`}>
                <PlusIcon aria-hidden className="size-4" />
                Add app
              </Link>
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
