import type { Metadata } from "next";
import Link from "next/link";
import { LiveChecksCard } from "@/components/settings/live-checks-card";
import { SettingsSkeleton } from "@/components/settings/settings-skeleton";
import { SECRET_KEY_MESSAGE } from "@/lib/live/key-input";
import type { LiveSettingsData } from "@/lib/live/settings-view";
import { demoSave, demoVerify } from "./actions";

// Internal: a preview of the settings page with fake data, so every state can be checked without a database (and scanned in CI).
export const metadata: Metadata = { title: "Settings page preview", robots: { index: false, follow: false } };

const base: LiveSettingsData = {
  slug: "acme-labs-x7k2",
  appId: "00000000-0000-4000-8000-000000000001",
  repoFullName: "acme-labs/notes-app",
  canManage: true,
  productionUrl: "https://notes.acme-labs.com",
  publicKey: "sb_publishable_your-key-here",
  hasPublicKey: true,
  enabled: true,
  verifiedAt: null,
  verifyToken: "0123456789abcdef0123456789abcdef",
  database: "hosted",
};

const STATES: Record<string, { data: LiveSettingsData; errors?: { urlError?: string; keyError?: string } }> = {
  admin: { data: base },
  empty: { data: { ...base, productionUrl: null, publicKey: null, hasPublicKey: false, enabled: false, database: "not_connected" } },
  verified: { data: { ...base, verifiedAt: "2026-12-04T10:00:00Z" } },
  sandbox: { data: { ...base, database: "sandbox" } },
  errors: { data: base, errors: { urlError: "The address must start with https://.", keyError: SECRET_KEY_MESSAGE } },
  member: { data: { ...base, canManage: false, publicKey: null, verifyToken: null } },
};

export default async function Page({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  const { state } = await searchParams;
  const name = typeof state === "string" ? state : "admin";
  const loading = name === "loading";
  const fixture = STATES[Object.hasOwn(STATES, name) ? name : "admin"]!;
  const linkClass = "rounded-md border px-2.5 py-1.5 text-sm hover:bg-accent";
  return (
    <div className="container-page flex flex-col gap-8 py-10">
      <nav aria-label="Preview states" className="flex flex-col gap-3 rounded-xl border bg-muted/30 p-4">
        <p className="text-sm font-medium">Design preview: fake data, nothing here is real.</p>
        <ul className="flex flex-wrap gap-2">
          {[...Object.keys(STATES), "loading"].map((item) => (
            <li key={item}>
              <Link href={`/design/settings?state=${item}`} aria-current={item === name ? "page" : undefined} className={`${linkClass} aria-[current=page]:border-brand aria-[current=page]:bg-brand/10`}>
                {item}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {loading ? <SettingsSkeleton /> : <LiveChecksCard key={name} data={fixture.data} save={demoSave} verify={demoVerify} {...(fixture.errors ? { initialErrors: fixture.errors } : {})} />}
    </div>
  );
}
