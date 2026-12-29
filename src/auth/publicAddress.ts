/**
 * Serves a hosted deployment at its public name only.
 *
 * With WA_EDGE_VERIFY_SHA256 set, a request that asks for the host's own
 * *.run.app address is answered 421 unless it carries the value whose SHA-256
 * that is, which the proxy in front of the public name sends. Unset (every
 * self-hosted copy), nothing is checked.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

const VERIFY_HEADER = "x-origin-verify";

/**
 * WA_EDGE_VERIFY_SHA256: one or more SHA-256 hashes, separated by spaces, so
 * the value can be changed without a gap. Anything else stops the process: a
 * typo would refuse the proxy, and with it every caller.
 */
export function parseEdgeHashes(value: string | undefined): string[] {
  const hashes = (value ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (hashes.some((hash) => !/^[0-9a-f]{64}$/.test(hash))) {
    throw new Error("WA_EDGE_VERIFY_SHA256 must be SHA-256 hashes (64 hex characters each), separated by spaces");
  }
  return hashes;
}

function sentByEdge(req: IncomingMessage, hashes: readonly string[]): boolean {
  const sent = req.headers[VERIFY_HEADER];
  if (typeof sent !== "string" || !sent) return false;
  const digest = createHash("sha256").update(sent).digest();
  return hashes.some((hash) => timingSafeEqual(digest, Buffer.from(hash, "hex")));
}

/** The SDK rebuilds its headers from rawHeaders and hands them to tool handlers, so off both. */
function dropVerifyHeader(req: IncomingMessage): void {
  delete req.headers[VERIFY_HEADER];
  for (let i = req.rawHeaders.length - 2; i >= 0; i -= 2) {
    if (req.rawHeaders[i]?.toLowerCase() === VERIFY_HEADER) req.rawHeaders.splice(i, 2);
  }
}

/** Whether to refuse this request. Takes the proxy's value off it either way. */
export function askedForPrivateAddress(req: IncomingMessage, hashes: readonly string[]): boolean {
  const viaEdge = sentByEdge(req, hashes);
  dropVerifyHeader(req);
  if (!hashes.length || viaEdge) return false;
  const host = (req.headers.host ?? "").toLowerCase().replace(/:\d*$/, "").replace(/\.$/, "");
  return host.endsWith(".run.app");
}
