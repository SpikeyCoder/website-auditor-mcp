/**
 * The offer reaches the model: through createServer, over an in-memory transport, a PRO_REQUIRED
 * carries `offer` in the error text (the one copy a client is sure to pass on), for a plan boundary
 * and for a free account's monthly cap made by the real fromApiError. Both hosted surfaces.
 */
import { describe, it, expect, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../../src/mcp/server.js";
import { makeDeps, errorPayload } from "../helpers.js";
import { WaApiError, FREE_AUDIT_LIMIT_REASON } from "../../src/api/errors.js";
import type { ToolDeps } from "../../src/tools/context.js";

const FACTS = { site: "acme-bakery.internal", competitor: "Rival Ovens", trial_eligible: true, trial_charge_date: "2026-12-07", free_audits_left: 0, free_audits_reset: "2026-12-01" };
const CHATGPT = { upsellStyle: "info" as const, upsellInfoUrl: "https://website-auditor.io" };
const CLAUDE = { toolCopy: "neutral" as const, linkChannel: "claude" as const, freeAuditsChannel: "claude" as const };

async function call(deps: ToolDeps, name: string, args: Record<string, unknown>) {
  const server = createServer(deps);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(s), client.connect(c)]);
  await client.listTools();
  return client.callTool({ name, arguments: args });
}
const free = (config: object, over: object = {}) => makeDeps({
  tier: "free",
  config,
  client: { getUpgradeOffer: vi.fn(async () => ({ offer: FACTS })), ...over } as never,
});

describe("PRO_REQUIRED through the server", () => {
  for (const [label, config] of [["ChatGPT", CHATGPT], ["the Claude connector", CLAUDE]] as const) {
    it(`${label}: a tool outside the plan is an error result whose text carries the offer`, async () => {
      const res = await call(free(config), "track_site", { domain: "acme-bakery.internal" });
      expect(res.isError).toBe(true);
      const payload = errorPayload(res) as { code: string; message: string; offer?: { summary: string; upgrade_url: string; feature: string } };
      expect(payload.code).toBe("PRO_REQUIRED");
      expect(payload.offer?.feature).toBe("tracking");
      expect(payload.offer?.summary).toContain("Tracking acme-bakery.internal each week");
      expect(payload.message).toContain(payload.offer!.upgrade_url);
      expect(new URL(payload.offer!.upgrade_url).searchParams.get("tool")).toBe("track_site");
      // Nothing of the old list of six features.
      expect(payload.message).not.toMatch(/AI-visibility checks, monitoring, deltas, benchmarks/);
    });

    it(`${label}: the monthly cap, made by the API's 429, carries the offer with the day the audits come back`, async () => {
      const runAudit = vi.fn(async () => {
        throw new WaApiError("PRO_REQUIRED", "cap", {
          status: 429,
          upgradeUrl: "https://api.website-auditor.io/admin_portal/",
          details: { reason: FREE_AUDIT_LIMIT_REASON, limit: "monthly_cap", resets_at: "2026-12-01T00:00:00.000Z" },
        });
      });
      const deps = free(config, { runAudit });
      // A free audit caller: the gate lets run_audit through to the API.
      const res = await call({ ...deps, subscriptions: { resolve: async () => ({ tier: "free" as const, verified: true, freeAudit: true }) }, transport: "http", authVia: "oauth", config: { ...deps.config, freeAudits: true } }, "run_audit", { domain: "acme-bakery.internal" });
      const payload = errorPayload(res) as { code: string; offer?: { summary: string; feature: string } };
      expect(payload.code).toBe("PRO_REQUIRED");
      expect(payload.offer?.feature).toBe("audits");
      expect(payload.offer?.summary).toContain("December 1, 2026 (UTC)");
    });
  }

  it("an API that does not answer still gives the reply for the tool, never the generic list", async () => {
    const deps = free(CHATGPT, { getUpgradeOffer: vi.fn(async () => { throw new Error("down"); }) });
    const payload = errorPayload(await call(deps, "compare_competitors", { domain: "acme-bakery.internal", competitors: ["rival.example"] })) as { message: string; offer?: { summary: string } };
    expect(payload.offer?.summary).toContain("Comparing your site with a competitor");
  });
});
