import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { isPublicAddress } from "./address.ts";
import { SafeFetchError, safeFetch, type RawResponse, type SafeFetchOptions, type Transport } from "./safe-fetch.ts";

const PUBLIC = "93.184.216.34";
const limits = { maxBytes: 1000, timeoutMs: 2000 };

// A pretend network: remembers every request that would have left, and answers what the test says.
function network(answers: Record<string, Partial<RawResponse>> = {}, dns: Record<string, string[]> = {}) {
  const sent: { url: string; address: string }[] = [];
  const transport: Transport = async (url, pinned) => {
    sent.push({ url: url.href, address: pinned.address });
    return { status: 200, location: null, encoding: null, body: Buffer.from("hello"), ...answers[url.href] };
  };
  const options: SafeFetchOptions = { ...limits, transport, resolve: async (host) => (dns[host] ?? [PUBLIC]).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })) };
  return { options, sent };
}
const refusedWith = (reason: string) => (error: unknown) => error instanceof SafeFetchError && error.reason === reason;

test("refuses the cloud metadata address, and nothing is sent", async () => {
  const net = network();
  await assert.rejects(safeFetch("http://169.254.169.254/latest/meta-data/", net.options), refusedWith("refused"));
  await assert.rejects(safeFetch("https://169.254.169.254/", net.options), refusedWith("refused"));
  assert.equal(net.sent.length, 0);
});

test("refuses http://localhost:3000 in hosted mode, and every other way of saying 'this machine'", async () => {
  const net = network();
  for (const url of ["http://localhost:3000", "https://localhost:3000", "https://127.0.0.1/", "https://[::1]/", "https://app.localhost/", "https://0.0.0.0/", "https://2130706433/", "https://0x7f.1/", "https://[::ffff:127.0.0.1]/"]) {
    await assert.rejects(safeFetch(url, net.options), refusedWith("refused"), url);
  }
  assert.equal(net.sent.length, 0);
});

test("refuses a redirect to another host (and to http, and to a private address)", async () => {
  for (const location of ["https://evil.example.net/x", "http://site.example.com/x", "https://169.254.169.254/", "//evil.example.net/"]) {
    const net = network({ "https://site.example.com/": { status: 302, location } });
    await assert.rejects(safeFetch("https://site.example.com/", net.options), refusedWith("redirect"), location);
    assert.equal(net.sent.length, 1, location);
  }
});

test("follows at most 3 redirects on the same host", async () => {
  const hop = (n: number): Partial<RawResponse> => ({ status: 301, location: `/${n}` });
  const three = network({ "https://s.example.com/": hop(1), "https://s.example.com/1": hop(2), "https://s.example.com/2": hop(3) });
  assert.equal(await safeFetch("https://s.example.com/", three.options), "hello");
  const four = network({ "https://s.example.com/": hop(1), "https://s.example.com/1": hop(2), "https://s.example.com/2": hop(3), "https://s.example.com/3": hop(4) });
  await assert.rejects(safeFetch("https://s.example.com/", four.options), refusedWith("redirect"));
});

test("a name that resolves to a private address is refused, also when only ONE of its addresses is private", async () => {
  for (const addresses of [["10.0.0.5"], [PUBLIC, "192.168.1.1"], ["fd00::1"], ["::1"], []]) {
    const net = network({}, { "sneaky.example.com": addresses });
    await assert.rejects(safeFetch("https://sneaky.example.com/", net.options), refusedWith("refused"), addresses.join());
    assert.equal(net.sent.length, 0);
  }
});

test("the connection goes to the address that was checked", async () => {
  const net = network();
  await safeFetch("https://site.example.com/a", net.options);
  assert.deepEqual(net.sent, [{ url: "https://site.example.com/a", address: PUBLIC }]);
});

test("address ranges: private, loopback, link-local and friends are not public", () => {
  for (const bad of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fc00::1", "fdff::1", "fe80::1", "::ffff:10.0.0.1", "not-an-ip"]) assert.equal(isPublicAddress(bad), false, bad);
  for (const good of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(good), true, good);
});

test("only https; no user name; a compressed or oversized answer and an error status are refused", async () => {
  const net = network({
    "https://s.example.com/zip": { encoding: "gzip" },
    "https://s.example.com/big": { body: Buffer.alloc(1001) },
    "https://s.example.com/404": { status: 404 },
  });
  await assert.rejects(safeFetch("http://s.example.com/", net.options), refusedWith("refused"));
  await assert.rejects(safeFetch("ftp://s.example.com/", net.options), refusedWith("refused"));
  await assert.rejects(safeFetch("https://user:pw@s.example.com/", net.options), refusedWith("refused"));
  await assert.rejects(safeFetch("nonsense", net.options), refusedWith("refused"));
  await assert.rejects(safeFetch("https://s.example.com/zip", net.options), refusedWith("refused"));
  await assert.rejects(safeFetch("https://s.example.com/big", net.options), refusedWith("too_big"));
  await assert.rejects(safeFetch("https://s.example.com/404", net.options), (e) => e instanceof SafeFetchError && e.status === 404);
});

test("errors never carry the address (a query string could hold a secret)", async () => {
  await assert.rejects(safeFetch("https://127.0.0.1/?token=abc123", network().options), (e: Error) => !e.message.includes("abc123") && !e.message.includes("127.0.0.1"));
});

// A real request over the network stack, on the sandbox exception only: GET, no cookies, size and time limits.
test("sandbox exception: only the exact local origin, with a real server; size and time limits hold", async () => {
  const seen: { method: string | undefined; cookie: string | undefined; encoding: string | undefined }[] = [];
  const server = createServer((request, response) => {
    seen.push({ method: request.method, cookie: request.headers.cookie, encoding: request.headers["accept-encoding"] as string });
    if (request.url === "/slow") return; // never answers
    response.setHeader("set-cookie", "a=b");
    response.end(request.url === "/big" ? "x".repeat(5000) : "local ok");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  try {
    const options = { ...limits, allowLocalOrigin: origin };
    assert.equal(await safeFetch(`${origin}/`, options), "local ok");
    assert.equal(await safeFetch(`${origin}/`, options), "local ok");
    assert.deepEqual(seen[1], { method: "GET", cookie: undefined, encoding: "identity" });
    await assert.rejects(safeFetch(`${origin}/big`, options), refusedWith("too_big"));
    await assert.rejects(safeFetch(`${origin}/slow`, { ...options, timeoutMs: 200 }), refusedWith("unreachable"));
    await assert.rejects(safeFetch(`${origin}/`, limits), refusedWith("refused")); // without the exception
    await assert.rejects(safeFetch(`http://127.0.0.1:${port + 1}/`, options), refusedWith("refused")); // another port
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("a slow name lookup counts against the time limit", async () => {
  const started = Date.now();
  await assert.rejects(safeFetch("https://slow.example.com/", { ...limits, timeoutMs: 100, resolve: () => new Promise((done) => setTimeout(() => done([{ address: PUBLIC, family: 4 }]), 2000)) }), refusedWith("unreachable"));
  assert.ok(Date.now() - started < 1000);
});

test("IPv6: only global unicast is public, minus its special blocks", () => {
  for (const bad of ["::127.0.0.1", "::a9fe:a9fe", "64:ff9b:1::1", "::ffff:0:7f00:1", "2001::1", "100::1", "5f00::1", "3fff::1", "2002:7f00:1::"]) assert.equal(isPublicAddress(bad), false, bad);
  for (const good of ["2606:4700:4700::1111", "2a00:1450:4001::200e"]) assert.equal(isPublicAddress(good), true, good);
  assert.equal(isPublicAddress("168.63.129.16"), false);
});
