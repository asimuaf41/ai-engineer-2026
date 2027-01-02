"use client";

// The right side of the site header: "Sign in" when signed out, an avatar menu (email, main links, Sign out) when signed in.
// "My apps" lives here (not in the top bar). The app links open the selected app (read from the address); elsewhere /my-apps finds the app,
// or asks which one. Where the app's tabs show Audit, the menu leaves it out, so no link is in two menus.
// It asks the BROWSER who is signed in, so the public pages stay static (a server check would make every page dynamic).
// Until it knows, it shows an empty circle of the same size, so the header doesn't jump.
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui/components/dropdown-menu";
import { CheckIcon, CreditCardIcon, LayoutGridIcon, LogOutIcon, PlugIcon, SettingsIcon, ShieldCheckIcon, UsersIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useRef } from "react";
import { appHref, parseAppPath, selectedAppId } from "@/lib/apps/sections";
import { connectHrefs } from "@/lib/connect/links";
import { isSupabaseConfigured } from "@/lib/env.client";
import { signOut } from "@/lib/auth-actions";
import { markSignedOut, useAuthState } from "./use-auth-state";

const APP_LINKS = [
  { section: "audit", label: "Audit", Icon: ShieldCheckIcon },
  { section: "billing", label: "Billing", Icon: CreditCardIcon },
  { section: "settings", label: "Settings", Icon: SettingsIcon },
] as const;

type MenuApp = { id: string; name: string };

// Which app the address is about, and where each link goes. Used only inside an open menu or drawer,
// so reading the address never affects how the static public pages are built.
function useAppLinks() {
  const pathname = usePathname();
  const query = useSearchParams();
  const slug = /^\/o\/([^/]+)/.exec(pathname)?.[1];
  const appId = selectedAppId(pathname, query.get("app"));
  const hasTabs = parseAppPath(pathname) !== null;
  return {
    pathname,
    appId,
    heading: appId ? "Selected app" : "Your app",
    connections: slug && appId ? connectHrefs(slug, appId).page : null,
    links: APP_LINKS.filter((link) => !(hasTabs && link.section === "audit")).map((link) => ({
      ...link,
      href: slug && appId ? appHref(slug, appId, link.section) : `/my-apps?section=${link.section}`,
    })),
  };
}

function AppLinks({ apps }: { apps: MenuApp[] }) {
  const { pathname, appId, heading, connections, links } = useAppLinks();
  const name = apps.find((app) => app.id === appId)?.name;
  const onConnect = appId !== undefined && pathname.endsWith("/connect");

  return (
    <DropdownMenuGroup aria-label={name ? `${heading}: ${name}` : heading}>
      <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
        <span className="text-xs text-muted-foreground">{heading}</span>
        {name ? <span className="truncate text-sm font-medium text-foreground">{name}</span> : null}
      </DropdownMenuLabel>
      {links.map(({ section, label, Icon, href }) => (
        <DropdownMenuItem key={section} asChild>
          <Link href={href} aria-current={pathname === href ? "page" : undefined}>
            <Icon aria-hidden />
            {label}
            {pathname === href ? <CheckIcon aria-hidden className="ml-auto" /> : null}
          </Link>
        </DropdownMenuItem>
      ))}
      {connections ? (
        <DropdownMenuItem asChild>
          <Link href={connections} aria-current={onConnect ? "page" : undefined}>
            <PlugIcon aria-hidden />
            Connections
            {onConnect ? <CheckIcon aria-hidden className="ml-auto" /> : null}
          </Link>
        </DropdownMenuItem>
      ) : null}
    </DropdownMenuGroup>
  );
}

// Inside a workspace: links that belong to the workspace, not to one app.
function WorkspaceLinks() {
  const pathname = usePathname();
  const slug = /^\/o\/([^/]+)/.exec(pathname)?.[1];
  if (!slug) return null;
  const team = `/o/${slug}/team`;

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup aria-label="Workspace">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Workspace</DropdownMenuLabel>
        <DropdownMenuItem asChild>
          <Link href={team} aria-current={pathname === team ? "page" : undefined}>
            <UsersIcon aria-hidden />
            Team
            {pathname === team ? <CheckIcon aria-hidden className="ml-auto" /> : null}
          </Link>
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </>
  );
}

// The same links as rows of the phone drawer.
function DrawerLinks({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname, links, connections } = useAppLinks();
  const rows = [
    { href: "/my-apps", label: "My apps", Icon: LayoutGridIcon },
    ...links,
    ...(connections ? [{ href: connections, label: "Connections", Icon: PlugIcon }] : []),
  ];

  return (
    <ul className="flex flex-col">
      {rows.map(({ href, label, Icon }) => (
        <li key={href}>
          <Link
            href={href}
            onClick={onNavigate}
            aria-current={pathname === href ? "page" : undefined}
            className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-base font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Icon aria-hidden className="size-4" />
            {label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

// variant "drawer": full-width rows for the phone menu. onNavigate lets the drawer close itself after a click.
export function AuthMenu({
  variant = "menu",
  onNavigate,
  apps = [],
}: {
  variant?: "menu" | "drawer";
  onNavigate?: () => void;
  // Inside a workspace: its apps, so the menu can name the selected one.
  apps?: MenuApp[];
}) {
  const configured = isSupabaseConfigured();
  const state = useAuthState();
  const signOutForm = useRef<HTMLFormElement>(null);

  // Sign-in isn't set up on this server: show nothing rather than a button that can't work.
  if (!configured) return null;

  const drawer = variant === "drawer";

  if (state.status === "loading")
    return <div aria-hidden className={drawer ? "h-11" : "size-8"} />;

  if (state.status === "out") {
    return (
      <Link
        href="/login"
        onClick={onNavigate}
        className={
          drawer
            ? "flex h-11 items-center justify-center rounded-lg border text-base font-medium text-foreground hover:bg-accent"
            : "rounded-md px-3 py-1.5 text-sm font-medium text-foreground hover:bg-accent hover:text-accent-foreground"
        }
      >
        Sign in
      </Link>
    );
  }

  if (drawer) {
    return (
      <form
        action={signOut}
        onSubmit={markSignedOut}
        className="flex flex-col gap-2"
      >
        <p className="truncate text-sm text-muted-foreground">
          Signed in as{" "}
          <span className="font-medium text-foreground">
            {state.email ?? "your account"}
          </span>
        </p>
        <DrawerLinks onNavigate={onNavigate} />
        <button
          type="submit"
          className="flex h-11 items-center justify-center rounded-lg border text-base font-medium text-foreground hover:bg-accent"
        >
          Sign out
        </button>
      </form>
    );
  }

  const initial = (state.email ?? "?").charAt(0).toUpperCase();
  return (
    <>
      {/* The real sign-out is a Server Action. The menu item below submits this form. */}
      <form
        ref={signOutForm}
        action={signOut}
        onSubmit={markSignedOut}
        hidden
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Account menu"
          className="flex size-8 items-center justify-center rounded-full bg-brand text-sm font-semibold text-brand-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {initial}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
            <span className="text-xs text-muted-foreground">Signed in as</span>
            <span className="truncate text-sm font-medium text-foreground">
              {state.email ?? "your account"}
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href="/my-apps">
              <LayoutGridIcon aria-hidden />
              My apps
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <AppLinks apps={apps} />
          <WorkspaceLinks />
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              signOutForm.current?.requestSubmit();
            }}
          >
            <LogOutIcon aria-hidden />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
