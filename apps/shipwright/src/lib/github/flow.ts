// The two decisions of the GitHub connect return, as plain functions so they can be tested. Pure.

export type ReturnKind =
  | "request" // a member asked their GitHub org owner to approve the app: nothing to connect yet
  | "authorized" // they only proved who they are (code, no installation): look for an installation they already have
  | "installed" // they installed or updated the app (code + installation_id): check it and connect
  | "invalid"; // anything else

export function classifyReturn(input: { code?: string | undefined; installationId?: number | undefined; setupAction?: string | undefined }): ReturnKind {
  if (input.setupAction === "request") return "request";
  if (input.code && !input.installationId && !input.setupAction) return "authorized";
  if (input.code && input.installationId) return "installed";
  return "invalid";
}

// Exactly one installation of our app: connect it. None, or several accounts: GitHub's own install page decides.
export function chooseInstallation(found: { id: number }[]): { kind: "connect"; id: number } | { kind: "install" } {
  const [only, ...others] = found;
  return only && others.length === 0 ? { kind: "connect", id: only.id } : { kind: "install" };
}
