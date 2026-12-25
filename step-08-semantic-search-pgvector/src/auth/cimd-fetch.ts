import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * The network fetch the CIMD plugin uses to read a Client ID Metadata Document
 * (and any `jwks_uri` it names).
 *
 * With CIMD, the client's ID IS a URL, so a stranger chooses what this Worker
 * fetches. That makes it a server-side request forgery (SSRF) risk: someone
 * could point us at an internal address, a huge file or a server that never
 * answers. So every fetch here is fenced in:
 *
 * - https only, and the host must be public (never localhost, a private,
 *   link-local or other special-use address, or a cloud metadata name)
 * - each name is also resolved over DNS-over-HTTPS, and refused if ANY answer
 *   is not public
 * - redirects are never followed (a redirect could point somewhere private)
 * - a short timeout, so a slow server can't hold the sign-in open
 * - a small size limit, read as a stream, so a huge body is cut off early
 *
 * One honest limit: a Worker can't pin a connection to the address it checked,
 * so a name could in theory resolve to a public address for our check and a
 * private one for the fetch (DNS rebinding). Cloudflare's network adds the
 * missing guarantee: Workers can't reach private networks at all, and a fetch to
 * a name that resolves to a private or reserved address is refused by
 * Cloudflare (error 1000), so the check below is defence in depth, not the only
 * wall.
 */

// A metadata document is a few hundred bytes; 5 KB leaves room and no more.
const MAX_BYTES = 5 * 1024;
// Long enough for a real client's server, short enough not to stall sign-in.
const TIMEOUT_MS = 3_000;
// Cloudflare's public DNS-over-HTTPS resolver.
const DOH_URL = "https://cloudflare-dns.com/dns-query";

export class UnsafeMetadataUrlError extends Error {
  constructor(reason: string) {
    super(`Refused to fetch client metadata: ${reason}`);
    this.name = "UnsafeMetadataUrlError";
  }
}

/** Every A and AAAA answer for `host`, from DNS-over-HTTPS. */
async function resolveAddresses(host: string, signal: AbortSignal): Promise<string[]> {
  const addresses: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const url = `${DOH_URL}?name=${encodeURIComponent(host)}&type=${type}`;
    const response = await fetch(url, { headers: { accept: "application/dns-json" }, signal });
    if (!response.ok) throw new UnsafeMetadataUrlError(`DNS lookup for ${host} failed`);
    const body = (await response.json()) as { Answer?: { type: number; data: string }[] };
    // Type 1 is A, 28 is AAAA. CNAME steps (type 5) are skipped: their final
    // addresses are in the same answer list.
    for (const answer of body.Answer ?? []) {
      if (answer.type === 1 || answer.type === 28) addresses.push(answer.data);
    }
  }
  return addresses;
}   

/** Throws unless `url` is https on a host whose every address is public. */
async function assertSafeUrl(url: URL, signal: AbortSignal): Promise<void> {
  if (url.protocol !== "https:") throw new UnsafeMetadataUrlError("only https URLs are allowed");
  if (url.username || url.password) throw new UnsafeMetadataUrlError("URLs with credentials are not allowed");
  // The syntactic check catches IP literals and special names (localhost,
  // 10.0.0.1, [::1], 169.254.169.254, metadata.google.internal...).
  if (!isPublicRoutableHost(url.hostname)) throw new UnsafeMetadataUrlError(`${url.hostname} is not a public host`);

  const isIpLiteral = /^[\d.]+$/.test(url.hostname) || url.hostname.startsWith("[");
  if (isIpLiteral) return; // already classified above; nothing to resolve
  const addresses = await resolveAddresses(url.hostname, signal);
  if (addresses.length === 0) throw new UnsafeMetadataUrlError(`${url.hostname} does not resolve`);
  for (const address of addresses) {
    if (!isPublicRoutableHost(address)) {
      throw new UnsafeMetadataUrlError(`${url.hostname} resolves to a non-public address`);
    }
  }
}

/** Reads at most MAX_BYTES of the body, and fails if there is more. */
async function readLimited(response: Response): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_BYTES) throw new UnsafeMetadataUrlError(`the document is larger than ${MAX_BYTES} bytes`);

  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel(); // stop downloading the rest
      throw new UnsafeMetadataUrlError(`the document is larger than ${MAX_BYTES} bytes`);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  // One deadline for the DNS check and the fetch together. The plugin may pass
  // its own signal too; whichever fires first wins.
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;

  await assertSafeUrl(url, signal);
  const response = await fetch(url, {
    method: "GET",
    headers: { accept: "application/json" },
    // "manual": a 3xx comes back as-is and the plugin treats it as a failure.
    redirect: "manual",
    signal,
  });
  if (response.status >= 300 && response.status < 400) {
    // Hand back the redirect without its body; the plugin refuses it.
    return new Response(null, { status: response.status, headers: response.headers });
  }
  const body = await readLimited(response);
  return new Response(body, { status: response.status, headers: response.headers });
};
