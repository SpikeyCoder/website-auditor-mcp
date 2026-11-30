/**
 * The address a person pastes into Claude's "Add custom connector" is the address that signs them in.
 *
 * The extension switch-over tells people to add the production address, then "sign in with the same email you
 * use for Website Auditor". Claude starts that sign-in only from an HTTP 401 carrying WWW-Authenticate, so this
 * holds the wire to it, on a real socket with the Claude box's configuration (WA_AUTH_CHALLENGE=http, the
 * production resource address):
 *
 *   - a request carrying no token to an account-only tool is a 401 with WWW-Authenticate: every such tool, one
 *     by one, never a 200 and never a redirect (no 3xx, no Location), so the sign-in cannot be sent anywhere but
 *     where the challenge names;
 *   - the challenge names this address's own metadata, on this host, and that metadata's `resource` is exactly
 *     the address pasted (Anthropic: "make `resource` match your MCP server URL exactly");
 *   - the metadata names the one authorization server;
 *   - the calls that must work before anyone signs in (initialize, tools/list, get_sample_audit,
 *     check_upgrade_status) answer 200 with no challenge, so the server itself asks for sign-in (with the 401)
 *     only at the first account-only tool call. When Claude shows its Connect button, at Add or at that first
 *     call, is Claude's: this holds the server's side only, and the README's wording allows either.
 *
 * (A token the authorization server rejects, an expired one, is a 401 too: tests/http/claudeConnector.test.ts.)
 *
 * The configuration is the runbook's first-deploy line (later --update-env-vars changes are out of its reach), so
 * a reformatted line fails the file with a message saying so. (The line's WA_INSTALL_ID only tells telemetry the
 * boxes apart; it changes no answer here.) This holds the code path, configured as the runbook
 * says. It does not check the live deployment (the metadata's `resource` is the configured value read back): that
 * is the Verify curl in docs/CLAUDE-CONNECTOR.md, a person's step, re-run when the service changes.
 */
import { afterEach, describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createWaHttpServer, type HttpServerOptions } from "../../src/http.js";
import { requiresAccount } from "../../src/auth/oauth.js";
import { SERVED_TOOLS } from "../../src/tools/registry.js";
import type { WaConfig } from "../../src/config.js";
import { makeDeps, testConfig } from "../helpers.js";

/**
 * What the Claude box is deployed with, read from the runbook's `--set-env-vars` line (docs/CLAUDE-CONNECTOR.md),
 * so the configuration under test is the documented one and cannot drift from it unseen.
 */
const RUNBOOK = readFileSync(join(__dirname, "..", "..", "docs", "CLAUDE-CONNECTOR.md"), "utf8");
/** The deploy command of the Claude box: the `--set-env-vars` line after `gcloud run deploy website-auditor-mcp-claude`. */
const DEPLOY_LINE = ((): string => {
  const lines = RUNBOOK.split("\n");
  const start = lines.findIndex((l) => l.includes("gcloud run deploy website-auditor-mcp-claude"));
  return start < 0 ? "" : (lines.slice(start, start + 6).find((l) => l.includes('--set-env-vars "')) ?? "");
})();
function deployed(name: string): string {
  const found = new RegExp(`${name}=([^,"]+)`).exec(DEPLOY_LINE);
  if (!found) throw new Error(`docs/CLAUDE-CONNECTOR.md names no ${name}: the runbook's deploy line changed`);
  return found[1];
}
/** The address people paste. */
const PASTED = deployed("WA_OAUTH_RESOURCE_URL");
const ISSUER = deployed("WA_OAUTH_ISSUER");
const SCOPES = deployed("WA_OAUTH_SCOPES").split(" ");
const CHALLENGE = deployed("WA_AUTH_CHALLENGE");
const TOOL_COPY = deployed("WA_TOOL_COPY");
const LINK_CHANNEL = deployed("WA_LINK_CHANNEL");
if (CHALLENGE !== "http" || TOOL_COPY !== "neutral") {
  throw new Error(
    `the runbook's Claude box line says WA_AUTH_CHALLENGE=${CHALLENGE} and WA_TOOL_COPY=${TOOL_COPY}: Claude signs in from a 401 only, and its copy is neutral (docs/CLAUDE-CONNECTOR.md)`,
  );
}

const CLAUDE: Partial<WaConfig> = {
  oauthIssuer: ISSUER,
  oauthResourceUrl: PASTED,
  oauthScope: SCOPES[0],
  oauthScopes: SCOPES,
  linkChannel: LINK_CHANNEL as WaConfig["linkChannel"],
  authChallenge: "http",
  toolCopy: "neutral",
};

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

async function listen(): Promise<string> {
  const options: HttpServerOptions = {
    config: testConfig({ apiKey: undefined, ...CLAUDE }),
    depsFactory: (config) => ({ ...makeDeps({ tier: "none", config }), transport: "http" }),
    tokenExchange: { resolve: async () => undefined },
  };
  const server = createWaHttpServer(options);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** redirect: "manual", so a 3xx is seen as one and not followed anywhere. */
function post(base: string, body: unknown) {
  return fetch(`${base}/mcp`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify(body),
  });
}
const toolCall = (name: string) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { domain: "example.com" } } });

const ACCOUNT_ONLY = SERVED_TOOLS.filter(requiresAccount).map((s) => s.name);
const OPEN = SERVED_TOOLS.filter((s) => !requiresAccount(s)).map((s) => s.name);

describe("the Claude box as the runbook's first-deploy line configures it: the pasted address signs a person in", () => {
  // The tools that answer before anyone signs in, named on purpose: a tool added to this list opens a door that
  // Claude's sign-in prompt would otherwise guard, so it should be a decision somebody makes here.
  const OPEN_ON_PURPOSE = ["check_upgrade_status", "get_sample_audit"];

  it("covers the tools there are: the account-only ones are gated, and only the named two are open", () => {
    expect(ACCOUNT_ONLY.length, "no account-only tool is served: the gate would test nothing").toBeGreaterThan(0);
    expect([...OPEN].sort(), "the set of tools open without an account changed: update OPEN_ON_PURPOSE on purpose").toEqual(OPEN_ON_PURPOSE);
  });

  it.each(ACCOUNT_ONLY)("%s with no token is a 401 with WWW-Authenticate, not a 200 and not a redirect", async (name) => {
    const base = await listen();
    const resp = await post(base, toolCall(name));
    expect(resp.status).toBe(401);
    expect(resp.status >= 300 && resp.status < 400).toBe(false);
    expect(resp.headers.get("location")).toBeNull();
    const challenge = resp.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('error="invalid_token"');
    expect(challenge).toContain(`scope="${SCOPES.join(" ")}"`);
    // Names this address's own metadata, on this address's own host: sign-in starts where the person pasted.
    const pointer = /resource_metadata="([^"]+)"/.exec(challenge)?.[1] ?? "";
    expect(new URL(pointer).origin).toBe(new URL(PASTED).origin);
    expect(new URL(pointer).pathname).toBe(`/.well-known/oauth-protected-resource${new URL(PASTED).pathname}`);
  });

  it("a request with no token and no tool at all is never a redirect", async () => {
    const base = await listen();
    for (const method of ["GET", "HEAD", "DELETE"]) {
      const resp = await fetch(`${base}/mcp`, { method, redirect: "manual" });
      expect(resp.status < 300 || resp.status >= 400, `${method} is never a redirect`).toBe(true);
      expect(resp.headers.get("location"), method).toBeNull();
    }
  });

  it("the challenge's metadata says the pasted address is the resource, and one authorization server", async () => {
    const base = await listen();
    const denied = await post(base, toolCall("run_audit"));
    const pointer = /resource_metadata="([^"]+)"/.exec(denied.headers.get("www-authenticate") ?? "")?.[1] ?? "";
    // Fetched from the local server by the path the challenge names; the host is the production one only because
    // that is the configured resource.
    const meta = await fetch(`${base}${new URL(pointer).pathname}`, { redirect: "manual" });
    expect(meta.status).toBe(200);
    const doc = (await meta.json()) as { resource: string; authorization_servers: string[]; scopes_supported: string[] };
    expect(doc.resource).toBe(PASTED);
    expect(doc.authorization_servers).toEqual([ISSUER]);
    expect(doc.scopes_supported).toEqual(SCOPES);
    // Sign-in is on the Website Auditor API's own host, not another host.
    expect(new URL(doc.authorization_servers[0]).protocol).toBe("https:");
    expect(new URL(doc.authorization_servers[0]).hostname).toBe("api.website-auditor.io");
  });

  it("initialize, tools/list and the two open tools answer 200 with no challenge, so the connector can be added first", async () => {
    const base = await listen();
    const init = await post(base, {
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "0" } },
    });
    expect(init.status).toBe(200);
    expect(init.headers.get("www-authenticate")).toBeNull();
    const list = await post(base, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(list.status).toBe(200);
    for (const name of OPEN) {
      const resp = await post(base, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: {} } });
      expect(resp.status, name).toBe(200);
      expect(resp.headers.get("www-authenticate"), name).toBeNull();
      // A 200 that carried an error would still be a connector that cannot show a person anything.
      const body = (await resp.json()) as { error?: unknown; result?: { isError?: boolean } };
      expect(body.error, `${name} answered a JSON-RPC error`).toBeUndefined();
      expect(body.result?.isError, `${name} answered a tool error`).not.toBe(true);
    }
  });
});
