"use client";

// The working sections of the app you are in (Billing and Settings are in the account menu). The row scrolls sideways if it must.
import { cn } from "@repo/ui/lib/utils";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { APP_TABS, appHref, parseAppPath } from "@/lib/apps/sections";

export function AppTabs({ slug, appId }: { slug: string; appId: string }) {
  const current = parseAppPath(usePathname())?.section;
  const list = useRef<HTMLUListElement>(null);
  // On a phone the row scrolls: bring the current tab into view when the page is opened by a link or a reload.
  useEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current]);
  return (
    <nav aria-label="App sections" className="-mt-4 mb-6 overflow-x-auto border-b sm:-mt-6 sm:mb-8">
      <ul ref={list} className="flex min-w-max gap-1">
        {APP_TABS.map(({ id, label }) => (
          <li key={id}>
            <Link
              href={appHref(slug, appId, id)}
              aria-current={id === current ? "page" : undefined}
              className={cn(
                "flex min-h-11 items-center border-b-2 px-3 text-sm font-medium outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
                id === current ? "border-brand text-foreground" : "border-transparent text-muted-foreground",
              )}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
