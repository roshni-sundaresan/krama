import { BadRequestException } from "@nestjs/common";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const privateV4 = (ip: string) => {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
};
const privateIp = (ip: string) => {
  if (isIP(ip) === 4) return privateV4(ip);
  const l = ip.toLowerCase();
  if (l.startsWith("::ffff:")) return privateV4(l.slice(7));
  return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80");
};

/**
 * A URL the server may call for the user: https only, no credentials in it, and nothing that resolves to this
 * machine or a private network (so a link cannot be used to reach internal services or cloud metadata).
 */
export async function assertPublicHttps(raw: string, what: string): Promise<URL> {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new BadRequestException(`${what}: this is not a valid link`); }
  if (u.protocol !== "https:") throw new BadRequestException(`${what}: use an https:// link`);
  if (u.username || u.password) throw new BadRequestException(`${what}: do not put a user name, password or token in the link`);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".") && isIP(host) === 0)
    throw new BadRequestException(`${what}: Krama can only reach public addresses, not ${host}`);
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new BadRequestException(`${what}: ${host} could not be found`);
  if (addrs.some((a) => privateIp(a.address))) throw new BadRequestException(`${what}: Krama can only reach public addresses, not ${host}`);
  return u;
}
