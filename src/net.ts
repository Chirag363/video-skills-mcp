import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(address, prefix, "ipv4");
}
const publicV6 = new net.BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const embedsV4 = new net.BlockList();
embedsV4.addSubnet("2001::", 32, "ipv6"); // Teredo
embedsV4.addSubnet("2002::", 16, "ipv6"); // 6to4
embedsV4.addSubnet("2001:db8::", 32, "ipv6"); // documentation

export function isPublicAddress(address: string): boolean {
  if (net.isIPv4(address)) return !blocked.check(address, "ipv4");
  // Only global unicast. That also leaves out loopback, link-local, unique-local, NAT64 and IPv4-mapped addresses.
  if (net.isIPv6(address)) return publicV6.check(address, "ipv6") && !embedsV4.check(address, "ipv6");
  return false;
}

const refuse = (host: string): Error => new Error(`Refused to fetch from "${host}": not a public address.`);

/** Checks the address actually being connected to, so a DNS answer cannot change between check and use. */
const publicLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
      return callback(refuse(hostname), "", 0);
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

const usesProxy = (url: URL): boolean =>
  process.env.NODE_USE_ENV_PROXY === "1" &&
  Boolean(
    url.protocol === "https:"
      ? process.env.HTTPS_PROXY || process.env.https_proxy
      : process.env.HTTP_PROXY || process.env.http_proxy
  );

async function assertPublicHost(url: URL): Promise<void> {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Only http and https URLs can be fetched, not "${url.protocol}".`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) ? !isPublicAddress(host) : !host.includes(".") || /\.(local|internal|localhost)\.?$/i.test(host)) {
    throw refuse(host);
  }
  if (usesProxy(url) && !net.isIP(host)) {
    // The proxy resolves the name and decides. Still refuse names this machine knows to be private (NO_PROXY hosts).
    const known = await dns.promises.lookup(host, { all: true }).catch(() => []);
    if (known.some((a) => !isPublicAddress(a.address))) throw refuse(host);
  }
}

/** GET that follows redirects and only ever connects to public addresses. */
export async function fetchPublic(
  rawUrl: string,
  options: { timeoutMs: number; allowPrivate?: boolean }
): Promise<http.IncomingMessage> {
  const signal = AbortSignal.timeout(options.timeoutMs);
  let url = new URL(rawUrl);
  for (let hop = 0; hop <= 5; hop++) {
    if (!options.allowPrivate) await assertPublicHost(url);
    const lookup = options.allowPrivate || usesProxy(url) ? undefined : publicLookup;
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      (url.protocol === "https:" ? https : http)
        .get(url, { signal, lookup, headers: { "user-agent": "video-skills-mcp", accept: "*/*" } }, resolve)
        .on("error", reject);
    });
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400 && response.headers.location) {
      response.resume();
      url = new URL(response.headers.location, url);
      continue;
    }
    if (status !== 200) {
      response.resume();
      throw new Error(`Failed to fetch asset URL (${status}): ${url.origin}${url.pathname}`);
    }
    return response;
  }
  throw new Error("Too many redirects.");
}
