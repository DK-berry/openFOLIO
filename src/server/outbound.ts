import { lookup } from "node:dns/promises";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { abortable } from "./connectors/types";

export class BodyTooLarge extends Error {}

export async function readBounded(
  stream: ReadableStream<Uint8Array> | null,
  limit: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!stream) return Buffer.alloc(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let complete = false;
  try {
    while (true) {
      const { value, done } = await (signal
        ? abortable(signal, () => reader.read())
        : reader.read());
      if (done) {
        complete = true;
        return Buffer.concat(chunks, size);
      }
      size += value.byteLength;
      if (size > limit) throw new BodyTooLarge();
      chunks.push(value);
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

const nonPublic = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  nonPublic.addSubnet(network, prefix);
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  nonPublic.addSubnet(network, prefix, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const metadata = new BlockList();
metadata.addSubnet("169.254.0.0", 16);
metadata.addAddress("100.100.100.200");
metadata.addAddress("fd00:ec2::254", "ipv6");
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8);
loopback.addAddress("::1", "ipv6");

type Policy = { localModel?: boolean; trustedOrigin?: string };
const hostnameOf = (url: URL) =>
  url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
const isLocalModel = (host: string) =>
  host === "localhost" ||
  (isIP(host) !== 0 &&
    loopback.check(host, isIP(host) === 6 ? "ipv6" : "ipv4"));

function allowAddress(address: string, local: boolean, trusted: boolean) {
  const version = isIP(address);
  const family = version === 6 ? "ipv6" : "ipv4";
  if (local) return loopback.check(address, family);
  if (trusted) return version !== 0 && !metadata.check(address, family);
  return (
    version !== 0 &&
    !nonPublic.check(address, family) &&
    (version === 4 || globalV6.check(address, "ipv6"))
  );
}

export function outboundUrl(input: string, policy: Policy = {}) {
  const url = new URL(input);
  const host = hostnameOf(url);
  const local = Boolean(policy.localModel && isLocalModel(host));
  const trusted = url.origin === policy.trustedOrigin;
  if (
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && (local || trusted))) ||
    (isIP(host)
      ? !allowAddress(host, local, trusted)
      : !local &&
        !trusted &&
        (!host.includes(".") ||
          host.endsWith(".localhost") ||
          host.endsWith(".local")))
  ) {
    throw new Error("出站地址未获授权");
  }
  return url;
}

export async function resolveOutbound(
  url: URL,
  policy: Policy,
  resolve = (host: string) => lookup(host, { all: true }),
) {
  const host = hostnameOf(outboundUrl(url.href, policy));
  const local = Boolean(policy.localModel && isLocalModel(host));
  const trusted = url.origin === policy.trustedOrigin;
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await resolve(host);
  if (
    !addresses.length ||
    addresses.some(({ address }) => !allowAddress(address, local, trusted))
  )
    throw new Error("出站地址未获授权");
  return addresses[0]!;
}

type OutboundInit = Omit<RequestInit, "body"> & { body?: string };

// The same DNS answer is used for policy and socket creation, preserving TLS
// hostname verification and preventing a second lookup at connection time.
export async function outboundFetch(
  input: string,
  init: OutboundInit = {},
  policy: Policy = {},
  transport?: typeof fetch,
): Promise<Response> {
  const url = outboundUrl(input, policy);
  const signal = init.signal ?? AbortSignal.timeout(30_000);
  signal.throwIfAborted();
  // Route and provider fixtures replace the transport with synthetic responses.
  const proxy = globalThis.openfolio && process.env.HTTPS_PROXY && policy.localModel && !isLocalModel(hostnameOf(url));
  if (proxy) await abortable(signal, () => resolveOutbound(url, policy));
  const fetcher =
    transport ?? (proxy ? fetch : undefined) ??
    (process.env.VITEST === "true"
      ? fetch
      : undefined);
  let response: Response;
  if (fetcher) {
    response = await abortable(signal, () =>
      fetcher(url.href, {
        ...init,
        signal,
        redirect: init.redirect ?? "error",
      }).then((result) => {
        if (signal.aborted) void result.body?.cancel().catch(() => undefined);
        return result;
      }),
    );
  } else {
    const pinned = await abortable(signal, () => resolveOutbound(url, policy));
    response = await new Promise<Response>((resolve, reject) => {
      const request = (url.protocol === "https:" ? https : http)(
        url,
        {
          agent: false,
          method: init.method,
          headers: Object.fromEntries(new Headers(init.headers)),
          signal,
          family: pinned.family,
          lookup: (_host, _options, callback) =>
            callback(null, pinned.address, pinned.family),
        },
        (incoming) => {
          const status = incoming.statusCode ?? 502;
          const headers = new Headers();
          for (let i = 0; i < incoming.rawHeaders.length; i += 2)
            headers.append(
              incoming.rawHeaders[i]!,
              incoming.rawHeaders[i + 1]!,
            );
          const empty =
            init.method === "HEAD" || [204, 205, 304].includes(status);
          if (empty) incoming.resume();
          resolve(
            new Response(
              empty
                ? null
                : (Readable.toWeb(
                    incoming,
                  ) as unknown as ReadableStream<Uint8Array>),
              { status, headers },
            ),
          );
        },
      );
      request.once("error", reject);
      request.end(init.body);
    });
  }
  if (
    init.redirect !== "manual" &&
    [301, 302, 303, 307, 308].includes(response.status)
  ) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error("出站重定向未获授权");
  }
  return response;
}

export function publicUrl(value: unknown) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (!url || !["http:", "https:"].includes(url.protocol)) return undefined;
  return url.origin + url.pathname;
}
