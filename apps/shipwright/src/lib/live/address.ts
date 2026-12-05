// Which IP addresses we never connect to (Day 17, SSRF protection). Pure: only Node's own BlockList.
import { BlockList, isIP } from "node:net";

// TWO lists on purpose: Node applies an IPv4-mapped IPv6 rule (::ffff:0:0/96) to plain IPv4 addresses too, which would refuse them all.
const blockedV4 = new BlockList();
// IPv4: this host, private networks, carrier NAT, loopback, link-local (cloud "metadata" lives there), protocol, benchmark, multicast, reserved.
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4], ["192.88.99.0", 24], ["168.63.129.16", 32],
] as const) blockedV4.addSubnet(network, prefix, "ipv4");
// IPv6 the other way round: only "global unicast" (2000::/3) can be public at all, which already leaves out loopback, private,
// link-local, multicast and every form that carries an IPv4 address in front. Inside it, the special blocks are refused too.
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
for (const [network, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blockedV6.addSubnet(network, prefix, "ipv6");

// True only for an address on the public internet.
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address, "ipv4");
  if (family === 6) {
    const plain = address.split("%")[0] as string;
    return globalV6.check(plain, "ipv6") && !blockedV6.check(plain, "ipv6");
  }
  return false;
}
