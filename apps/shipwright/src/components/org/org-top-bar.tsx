import { Badge } from "@repo/ui/components/badge";
import { ThemeToggle } from "@repo/ui/components/theme-toggle";
import Link from "next/link";
import { AuthMenu } from "@/components/auth/auth-menu";
import { LogoMark } from "@/components/logo";
import { ADMIN_ROLES, type MyOrg, type Org, type OrgRole } from "@/lib/orgs";
import { AppSwitcher, type NavApp } from "./app-switcher";
import { OrgSwitcher } from "./org-switcher";
import { QuickSwitcher } from "./quick-switcher";

const ROLE_LABEL: Record<OrgRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };

// The bar across the top of every workspace page, read left to right: workspace / app, then search and my account.
// On a phone the logo and chevrons make way for the names (the workspace menu still leads home), and everything stays on one line. An app's sections are tabs under this bar.
export function OrgTopBar({ org, role, orgs, apps = [] }: { org: Org; role: OrgRole; orgs: MyOrg[]; apps?: NavApp[] }) {
  const canManage = (ADMIN_ROLES as readonly string[]).includes(role);
  return (
    <header className="sticky top-0 z-40 border-b bg-background/80 backdrop-blur-md">
      <div className="container-page flex h-14 items-center gap-2">
        <Link href={`/o/${org.slug}`} aria-label={`${org.name} home`} className="hidden shrink-0 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:block">
          <LogoMark />
        </Link>
        <span aria-hidden className="hidden text-muted-foreground sm:inline">
          /
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-2">
          <OrgSwitcher currentSlug={org.slug} orgs={orgs} />
          <Badge variant="secondary" className="hidden shrink-0 md:inline-flex">
            {ROLE_LABEL[role]}
          </Badge>
          <AppSwitcher slug={org.slug} apps={apps} canManage={canManage} />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <QuickSwitcher slug={org.slug} orgs={orgs} apps={apps} canManage={canManage} />
          <ThemeToggle />
          <AuthMenu apps={apps} />
        </div>
      </div>
    </header>
  );
}
