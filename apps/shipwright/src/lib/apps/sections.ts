// The sections of one app, and their addresses. Pure, so it is easy to test.
export const APP_SECTIONS = [
  { id: "overview", label: "Overview" },
  { id: "audit", label: "Audit" },
  { id: "code", label: "Code" },
  { id: "billing", label: "Billing" },
  { id: "settings", label: "Settings" },
] as const;

export type AppSection = (typeof APP_SECTIONS)[number]["id"];

// The tabs are for working on the app. Billing and Settings manage it, so they live in the account menu.
export const APP_TABS = APP_SECTIONS.filter((item) => item.id === "overview" || item.id === "audit" || item.id === "code");

const APP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The app an address is about: in the path on the app's own pages, and in ?app= on the connect page.
export function selectedAppId(pathname: string, appParam: string | null): string | undefined {
  const inPath = parseAppPath(pathname)?.appId;
  if (inPath) return inPath;
  return /^\/o\/[^/]+\/connect$/.test(pathname) && appParam && APP_ID.test(appParam) ? appParam : undefined;
}

export function appHref(slug: string, appId: string, section: AppSection): string {
  const base = `/o/${slug}/apps/${appId}`;
  return section === "overview" ? base : `${base}/${section}`;
}

// Which app and section a path is in, or null outside an app. A fix pull request belongs to the audit it came from.
export function parseAppPath(pathname: string): { appId: string; section: AppSection } | null {
  const match = /^\/o\/[^/]+\/apps\/([^/]+)(?:\/([^/]+))?/.exec(pathname);
  const appId = match?.[1];
  if (!appId) return null;
  const segment = match[2] === "fixes" ? "audit" : match[2];
  return { appId, section: APP_SECTIONS.find((item) => item.id === segment)?.id ?? "overview" };
}
