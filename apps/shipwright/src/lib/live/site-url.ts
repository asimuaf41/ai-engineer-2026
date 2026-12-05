// What may be saved as an app's site address (Day 17). Pure. The fetcher checks again (and resolves the name) before any request.
import { isIP } from "node:net";

const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".test", ".example", ".invalid", ".home.arpa", ".lan", ".intranet"];

export function checkSiteUrl(input: string): { ok: true; url: string | null } | { ok: false; error: string } {
  const text = input.trim();
  if (text === "") return { ok: true, url: null };
  const refuse = (error: string) => ({ ok: false as const, error });
  if (text.length > 300 || /\s/.test(text)) return refuse("Enter one web address, without spaces.");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse("Enter a full address, like https://yourapp.com.");
  }
  if (url.protocol !== "https:") return refuse("The address must start with https://.");
  if (url.username || url.password) return refuse("Leave out the user name and password.");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (isIP(host)) return refuse("Use your site's name, not an IP address.");
  if (host === "localhost" || !host.includes(".") || PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) return refuse("That address only works on a private network. Use your public site.");
  return { ok: true, url: url.origin };
}
