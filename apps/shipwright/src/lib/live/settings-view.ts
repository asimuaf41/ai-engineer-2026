// The data and answers of the "Live checks" settings card (Day 17). Pure types and one small decision.
export type DatabaseStatus = "hosted" | "sandbox" | "not_connected";

export type LiveSettingsData = {
  slug: string;
  appId: string;
  repoFullName: string;
  canManage: boolean; // owners and admins; members only read
  productionUrl: string | null;
  publicKey: string | null; // a PUBLIC key; shown to owners and admins only
  hasPublicKey: boolean;
  enabled: boolean;
  verifiedAt: string | null;
  verifyToken: string | null; // null for members
  database: DatabaseStatus;
};

export type SaveResult = { ok: true; url?: string | null } | { ok: false; urlError?: string; keyError?: string; message?: string };
export type SaveAction = (slug: string, appId: string, input: { url: string; key: string; enabled: boolean }) => Promise<SaveResult>;
export type VerifyAction = (slug: string, appId: string) => Promise<{ ok: true } | { ok: false; reason: string }>;

export const DATABASE_LABEL: Record<DatabaseStatus, string> = { hosted: "hosted", sandbox: "sandbox", not_connected: "not connected" };

export function databaseStatus(input: { isSandbox: boolean; hasActiveConnection: boolean; hasProject: boolean }): DatabaseStatus {
  if (input.isSandbox) return "sandbox";
  return input.hasActiveConnection && input.hasProject ? "hosted" : "not_connected";
}
