/** WA_EDGE_VERIFY_SHA256: a hosted deployment answers at its public name only. */
import { createHash } from "node:crypto";
import { request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { askedForPrivateAddress } from "../../src/auth/publicAddress.js";
import { createWaHttpServer, httpOptionsFromEnv } from "../../src/http.js";
import { makeDeps, testConfig } from "../helpers.js";

const SECRET = "what-the-proxy-sends";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const RUN_APP = "some-service-123.us-central1.run.app";
const LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

async function ask(
  path: string,
  headers: Record<string, string>,
  { hashes = sha(SECRET) as string | undefined, method = "GET" } = {},
): Promise<{ status: number; body: string }> {
  const server = createWaHttpServer({
    ...httpOptionsFromEnv({ WA_EDGE_VERIFY_SHA256: hashes }),
    config: testConfig({ apiKey: undefined }),
    challengeToken: "tok",
    depsFactory: (config) => ({ ...makeDeps({ tier: "none", config }), transport: "http" }),
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  // http.request: fetch does not let a caller set Host.
  return new Promise((resolve, reject) => {
    const req = request(
      {
        port,
        path,
        method,
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(method === "POST" ? LIST : undefined);
  });
}
const list = (headers: Record<string, string>, hashes?: string) =>
  ask("/mcp", headers, { method: "POST", ...(hashes === undefined ? {} : { hashes }) });

describe("a hosted deployment's own address", () => {
  it("is refused, however it is written and whatever else is sent", async () => {
    for (const Host of [RUN_APP, RUN_APP.toUpperCase(), `${RUN_APP}:443`, `${RUN_APP}:`, `${RUN_APP}.`]) {
      expect((await list({ Host })).status, Host).toBe(421);
    }
    for (const extra of [
      { "X-Origin-Verify": "wrong" },
      { "X-Origin-Verify": sha(SECRET) },
      { "X-Forwarded-Host": "mcp.website-auditor.io" },
    ]) {
      expect((await list({ Host: RUN_APP, ...extra })).status, JSON.stringify(extra)).toBe(421);
    }
    expect((await ask("/.well-known/openai-apps-challenge", { Host: RUN_APP })).status).toBe(421);
    expect((await ask("/mcp", { Host: RUN_APP }, { method: "OPTIONS" })).status).toBe(421);
  });

  it("still answers the proxy, and the health probe", async () => {
    const served = await list({ Host: RUN_APP, "X-Origin-Verify": SECRET });
    expect(served.status).toBe(200);
    expect(served.body).toContain("get_sample_audit");
    expect((await ask("/health", { Host: RUN_APP })).status).toBe(200);
  });

  it("is the only one checked", async () => {
    expect((await list({ Host: "localhost:8787" })).status).toBe(200);
  });

  it("takes the proxy's value off the request, checked or not", () => {
    for (const hashes of [[sha(SECRET)], []]) {
      const req = {
        headers: { host: "localhost", "x-origin-verify": SECRET, accept: "a" },
        rawHeaders: ["Host", "localhost", "X-Origin-Verify", SECRET, "x-origin-verify", "again", "Accept", "a"],
      } as unknown as IncomingMessage;
      askedForPrivateAddress(req, hashes);
      expect(req.headers).toEqual({ host: "localhost", accept: "a" });
      expect(req.rawHeaders).toEqual(["Host", "localhost", "Accept", "a"]);
    }
  });

  it("is open when nothing is configured", async () => {
    for (const unset of ["", "  ", "${WA_EDGE_VERIFY_SHA256}"]) {
      expect((await list({ Host: RUN_APP }, unset)).status, JSON.stringify(unset)).toBe(200);
    }
  });
});

describe("WA_EDGE_VERIFY_SHA256", () => {
  it("takes several, so the value can be changed without a gap", async () => {
    const both = `${sha("old")}  ${sha(SECRET).toUpperCase()}`;
    expect((await list({ Host: RUN_APP, "X-Origin-Verify": SECRET }, both)).status).toBe(200);
    expect((await list({ Host: RUN_APP, "X-Origin-Verify": "old" }, both)).status).toBe(200);
  });

  it("stops the server when it is not a hash, rather than refusing everyone", () => {
    for (const bad of ["on", sha(SECRET).slice(1), `${sha(SECRET)},${sha("old")}`]) {
      expect(() =>
        createWaHttpServer({ config: testConfig({ apiKey: undefined }), edgeVerifySha256: bad }),
      ).toThrow(/WA_EDGE_VERIFY_SHA256/);
    }
  });
});
