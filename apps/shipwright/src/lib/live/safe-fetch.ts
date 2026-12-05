// Fetching a URL that a founder typed (Day 17). The danger is SSRF: an address that points back into our own network or a cloud
// "metadata" service. So: https only, the host is resolved FIRST and every answer must be a public address, and the connection is
// PINNED to the address that was checked (a second DNS answer can't redirect it). GET only, no cookies, at most 3 redirects to the
// same host, limits on size and time. Errors carry a reason word, never a URL with a query or any content.
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { isPublicAddress } from "./address.ts";

export type SafeFetchReason = "refused" | "unreachable" | "status" | "too_big" | "redirect";

export class SafeFetchError extends Error {
  reason: SafeFetchReason;
  status: number | null;

  constructor(reason: SafeFetchReason, status: number | null = null) {
    super(`The page could not be fetched (${reason}${status ? ` ${status}` : ""})`);
    this.name = "SafeFetchError";
    this.reason = reason;
    this.status = status;
  }
}

export type Address = { address: string; family: number };
export type RawResponse = { status: number; location: string | null; encoding: string | null; body: Buffer };
export type Transport = (url: URL, pinned: Address, options: { maxBytes: number; signal: AbortSignal }) => Promise<RawResponse>;

export type SafeFetchOptions = {
  maxBytes: number;
  timeoutMs: number;
  // Development sandbox only: this exact origin (http://127.0.0.1:port or http://localhost:port) may be fetched. Never set in production.
  allowLocalOrigin?: string | undefined;
  signal?: AbortSignal | undefined;
  resolve?: (hostname: string) => Promise<Address[]>;
  transport?: Transport;
};

const MAX_REDIRECTS = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

const systemResolve = (hostname: string): Promise<Address[]> => dnsLookup(hostname, { all: true, verbatim: true });

// The real request. `lookup` hands Node the address we checked, so it can not ask DNS again and get a different one.
const nodeTransport: Transport = (url, pinned, { maxBytes, signal }) =>
  new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(
      url,
      {
        method: "GET",
        agent: false,
        signal,
        // Newer Node asks for all addresses at once; older code asks for one. Both get the checked one.
        lookup: ((_host: string, options: { all?: boolean }, callback: (error: Error | null, address: unknown, family?: number) => void) => {
          if (options.all) callback(null, [pinned]);
          else callback(null, pinned.address, pinned.family);
        }) as never,
        headers: { accept: "text/html,application/javascript,text/plain,*/*", "accept-encoding": "identity", "user-agent": "Shipwright-live-check" },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const head = { status, location: response.headers.location ?? null, encoding: response.headers["content-encoding"] ?? null };
        if (status < 200 || status >= 300) {
          response.destroy();
          resolve({ ...head, body: Buffer.alloc(0) });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            response.destroy();
            reject(new SafeFetchError("too_big"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ ...head, body: Buffer.concat(chunks) }));
        response.on("error", () => reject(new SafeFetchError("unreachable")));
      },
    );
    request.on("error", (error) => reject(error instanceof SafeFetchError ? error : new SafeFetchError("unreachable")));
    request.end();
  });

// The checked address to connect to, or a refusal.
async function allowedAddress(url: URL, options: SafeFetchOptions, signal: AbortSignal): Promise<Address> {
  if (url.username || url.password) throw new SafeFetchError("refused");
  if (options.allowLocalOrigin && url.origin === options.allowLocalOrigin && LOCAL_HOSTS.has(url.hostname)) return { address: "127.0.0.1", family: 4 };
  if (url.protocol !== "https:") throw new SafeFetchError("refused");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) throw new SafeFetchError("refused");
  let addresses: Address[];
  if (isIP(host)) addresses = [{ address: host, family: isIP(host) }];
  else {
    try {
      // The name lookup counts against the time limit too.
      const timedOut = new Promise<never>((_, reject) => {
        if (signal.aborted) reject(new Error("timeout"));
        else signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
      });
      addresses = await Promise.race([(options.resolve ?? systemResolve)(host), timedOut]);
    } catch {
      throw new SafeFetchError("unreachable");
    }
  }
  // ALL of them: one private answer among public ones is enough to refuse.
  if (addresses.length === 0 || !addresses.every((entry) => isPublicAddress(entry.address))) throw new SafeFetchError("refused");
  return addresses[0] as Address;
}

export async function safeRequest(input: string, options: SafeFetchOptions): Promise<{ text: string; url: string }> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new SafeFetchError("refused");
  }
  const send = options.transport ?? nodeTransport;
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;

  for (let hop = 0; ; hop += 1) {
    const pinned = await allowedAddress(url, options, signal);
    let response: RawResponse;
    try {
      response = await send(url, pinned, { maxBytes: options.maxBytes, signal });
    } catch (error) {
      throw error instanceof SafeFetchError ? error : new SafeFetchError("unreachable");
    }
    if (REDIRECTS.has(response.status) && response.location) {
      if (hop >= MAX_REDIRECTS) throw new SafeFetchError("redirect");
      let next: URL;
      try {
        next = new URL(response.location, url);
      } catch {
        throw new SafeFetchError("redirect");
      }
      if (next.host !== url.host || next.protocol !== url.protocol) throw new SafeFetchError("redirect");
      url = next;
      continue;
    }
    if (response.status < 200 || response.status >= 300) throw new SafeFetchError("status", response.status);
    // We asked for uncompressed. A compressed answer could unpack to something huge: refused.
    if (response.encoding && response.encoding.toLowerCase() !== "identity") throw new SafeFetchError("refused");
    if (response.body.length > options.maxBytes) throw new SafeFetchError("too_big");
    return { text: response.body.toString("utf8"), url: url.href };
  }
}

export async function safeFetch(url: string, options: SafeFetchOptions): Promise<string> {
  return (await safeRequest(url, options)).text;
}
