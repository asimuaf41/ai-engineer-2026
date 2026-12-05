// "Is this site yours?" (Day 17). The founder puts a small file on the site; we fetch it. Pure: I/O is passed in.
export const VERIFY_PATH = "/.well-known/shipwright-verify.txt";
export const VERIFY_TIMEOUT_MS = 5_000;
export const verifyLine = (token: string) => `shipwright-verify=${token}`;

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export type VerifyDeps = {
  loadApp(): Promise<{ productionUrl: string | null; token: string } | null>;
  get(url: string): Promise<string>; // safeFetch with a 5 s limit
  markVerified(checkedUrl: string): Promise<boolean>; // false when the address changed in the meantime
};

export async function verifySiteCore(deps: VerifyDeps): Promise<VerifyResult> {
  const app = await deps.loadApp();
  if (!app) return { ok: false, reason: "We couldn't find this app." };
  if (!app.productionUrl) return { ok: false, reason: "Save your site's address first." };

  let address: string;
  try {
    address = new URL(VERIFY_PATH, new URL(app.productionUrl).origin).href;
  } catch {
    return { ok: false, reason: "The saved address isn't a valid web address." };
  }
  let content: string;
  try {
    content = await deps.get(address);
  } catch (error) {
    const reason = (error as { reason?: unknown }).reason;
    if (reason === "refused") return { ok: false, reason: "That address isn't a public website, so we won't fetch it." };
    if (reason === "status") return { ok: false, reason: `We couldn't find the file. Add it at ${VERIFY_PATH} and publish your site.` };
    if (reason === "redirect") return { ok: false, reason: "The file address redirects somewhere else. It must be served by the same site." };
    return { ok: false, reason: "We couldn't load your site. Check that it is online and try again." };
  }
  if (content.trim() !== verifyLine(app.token)) return { ok: false, reason: "The file is there, but its content doesn't match. Copy the line exactly." };
  return (await deps.markVerified(app.productionUrl)) ? { ok: true } : { ok: false, reason: "The address changed while we were checking. Try again." };
}
