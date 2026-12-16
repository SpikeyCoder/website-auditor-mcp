/**
 * The free audit on the hosted agents service, for Google Antigravity
 * (WA_FREE_AUDITS=antigravity, owner's ask 2026-12-15), and the trial said up front there.
 *
 * Same audit and allowance as ChatGPT's and Claude's. What differs is the copy: the service keeps
 * Claude's neutral copy (descriptions describe, they do not direct) but states the trial and the
 * price, the trial first (config.ts statesTermsUpFront). Claude's and ChatGPT's copy must not
 * change with it: pinned below and in freeAllowanceWording.test.ts.
 */
import { describe, it, expect, vi } from "vitest";
import { isDirectoryChannel, loadConfig } from "../../src/config.js";
import { WaApiClient } from "../../src/api/client.js";
import { WaApiError, FREE_AUDIT_LIMIT_REASON } from "../../src/api/errors.js";
import { buildInstructions } from "../../src/mcp/instructions.js";
import { SERVED_TOOLS, descriptionFor } from "../../src/tools/registry.js";
import { gateKeyedTool, type ToolDeps } from "../../src/tools/context.js";
import { runAudit } from "../../src/tools/runAudit.js";
import { getSampleAudit } from "../../src/tools/sampleAudit.js";
import { checkUpgradeStatus } from "../../src/tools/checkUpgradeStatus.js";
import { trialTerms } from "../../src/tools/upgrade.js";
import { makeDeps, fixedResolution } from "../helpers.js";

const ENV = {
  WA_FREE_AUDITS: "antigravity", WA_AUTH_CHALLENGE: "http", WA_TOOL_COPY: "neutral", WA_LINK_CHANNEL: "mcp",
  WA_OAUTH_ISSUER: "https://api.website-auditor.io", WA_OAUTH_RESOURCE_URL: "https://agents-mcp.website-auditor.io/mcp",
};
const CLAUDE_ENV = { ...ENV, WA_FREE_AUDITS: "claude", WA_LINK_CHANNEL: "claude" };
const PORTAL = "https://api.website-auditor.io/admin_portal/";
const ALLOWANCE = "3 audits a month are free on an account connected through Google Antigravity that has no plan";
const SAYS = `${ALLOWANCE}; Pro (${trialTerms()}) adds weekly tracking of a site and more`;
const instructions = (channel: "antigravity" | "claude") => buildInstructions(PORTAL, "link", "http", true, "neutral", channel);
const spec = (name: string) => SERVED_TOOLS.find((s) => s.name === name)!;

function deps(over: Partial<Parameters<typeof makeDeps>[0]> & { apiKey?: string } = {}, authVia?: ToolDeps["authVia"]): ToolDeps {
  const { apiKey, ...rest } = over;
  return { ...makeDeps({ ...rest, config: { ...loadConfig(ENV), apiKey } }), transport: "http", authVia };
}

describe("turning it on", () => {
  it("takes the agents service's whole shape, and nothing else", () => {
    expect(loadConfig(ENV).freeAuditsChannel).toBe("antigravity");
    expect(loadConfig({ ...ENV, WA_LINK_CHANNEL: undefined }).freeAuditsChannel).toBe("antigravity");
    for (const wrong of [
      { WA_LINK_CHANNEL: "claude" }, { WA_LINK_CHANNEL: "chatgpt" }, { WA_TOOL_COPY: "full" }, { WA_UPSELL_STYLE: "info" },
    ]) {
      const config = loadConfig({ ...ENV, ...wrong });
      expect(config.freeAudits, JSON.stringify(wrong)).toBe(false);
      expect(config.freeAuditsChannel, JSON.stringify(wrong)).toBeUndefined();
    }
  });

  it("takes only Antigravity's grant, and the others do not take it", async () => {
    const read = (env: Record<string, string | undefined>, channel: string) =>
      new WaApiClient({ ...loadConfig(env), apiKey: "wa_k" }, {
        fetch: (async () => new Response(JSON.stringify({ tier: "free", status: "none", free_audits: { eligible: true, channel } }), { status: 200 })) as never,
      }).getSubscription();
    expect((await read(ENV, "antigravity")).freeAudits).toBe(true);
    expect((await read(ENV, "claude")).freeAudits).toBeUndefined();
    expect((await read(ENV, "chatgpt")).freeAudits).toBeUndefined();
    expect((await read(CLAUDE_ENV, "antigravity")).freeAudits).toBeUndefined();
  });

  it("without the flag the service keeps Claude's neutral copy, and no offer in a cap", () => {
    expect(isDirectoryChannel(loadConfig({ ...ENV, WA_FREE_AUDITS: undefined }))).toBe(true);
    expect(isDirectoryChannel(loadConfig(CLAUDE_ENV))).toBe(true);
    expect(isDirectoryChannel(loadConfig(ENV))).toBe(false);
  });
});

describe("the trial is said, and before the price", () => {
  it("trialTerms leads with the trial", () => {
    expect(trialTerms()).toMatch(/^7-day free trial for eligible new customers, then \$\d+\/month — payment method required/);
  });

  it("in the instructions' billing paragraph, while the rest stays neutral copy", () => {
    const text = instructions("antigravity");
    const billing = text.split("\n\n").find((p) => p.startsWith("3 audits a month"))!;
    expect(billing).toContain(`${SAYS}. Connecting an account does not need a subscription: `);
    expect(text).toContain("FREE AUDITS.");
    expect(text).toContain("WHAT IT IS FOR.");
    expect(text).not.toContain("WHEN TO OFFER THIS without being asked");
    expect(text).not.toContain("connected through Claude");
    expect(text).toContain("its prerequisites first, then the price");
    // A sentence of its own after the PRO_REQUIRED answer, and not inside the first connection's.
    expect(text.split("billed from today")).toHaveLength(2);
    expect(text).toContain(`where plans are described (${PORTAL}). A reply that says it is billed from today means this account has no trial to offer.`);
    expect(text).toContain(`where plans are described (${PORTAL}), and offer get_sample_audit meanwhile.`);
  });

  it("Claude's instructions still state neither up front", () => {
    const text = instructions("claude");
    expect(text).toContain("3 audits a month are free on an account connected through Claude that has no plan; weekly tracking of a site and more need a Website Auditor subscription");
    expect(text).not.toMatch(/7-day|\$\d|Antigravity/);
    // Word for word as its directory review read it.
    expect(text.split(`give the price, the trial and its prerequisites, and where plans are described (${PORTAL})`)).toHaveLength(3);
    expect(text).not.toContain("prerequisites first");
    expect(text).toBe(buildInstructions(PORTAL, "link", "http", true, "neutral", true));
  });

  it("in the descriptions of the tools that need a subscription; the free ones say the allowance", () => {
    const on = (name: string) => descriptionFor(spec(name), "link", "neutral", "antigravity");
    for (const name of ["run_audit", "get_ai_visibility"]) {
      expect(on(name)).toContain(`${ALLOWANCE}.`);
      expect(on(name)).not.toContain("Requires a Website Auditor subscription");
    }
    expect(on("get_sample_audit")).toContain(`For a real audit, ${SAYS}.`);
    for (const name of ["track_site", "compare_competitors", "get_gtm_plan"]) {
      expect(on(name)).toContain(` Requires a Website Auditor subscription (${trialTerms()}).`);
      expect(on(name)).not.toContain("call get_sample_audit first");
      expect(descriptionFor(spec(name), "link", "neutral", "claude")).not.toMatch(/trial|\$\d/);
    }
  });

  it("in the sample's note and price, the first-connection AUTH_REQUIRED and the status reply", async () => {
    const sample = await getSampleAudit({}, deps());
    expect(sample.ok && sample.data.note).toContain(`${SAYS}.`);
    expect(sample.ok && sample.data.price).toBe(trialTerms());
    const gate = await gateKeyedTool(deps({ subscriptions: fixedResolution({ tier: "none", verified: true }) }));
    expect(gate && !gate.ok && gate.error.message).toContain(`${SAYS}. Plans are described at`);
    const status = await checkUpgradeStatus({}, deps());
    expect(status.ok && status.data.message).toContain(`${ALLOWANCE}; Pro adds weekly tracking of a site and more.`);
  });

  it("in a connected free account's status: general terms while its eligibility is unknown, none once it is known to have none", async () => {
    const say = async (offer: unknown) => {
      const res = await checkUpgradeStatus({}, deps({
        apiKey: "wa_connected",
        client: {
          getSubscription: vi.fn(async () => ({ tier: "free", status: "none", freeAudits: true })),
          getUpgradeOffer: vi.fn(async () => { if (!offer) throw new Error("down"); return { offer }; }),
        } as never,
      }, "oauth"));
      if (!res.ok) throw new Error(res.error.message);
      return res.data.message;
    };
    expect(await say(null)).toContain(`(${trialTerms()}).`);
    expect(await say({ trial_eligible: false })).not.toMatch(/trial/i);
    expect(await say({ trial_eligible: true, trial_charge_date: "2026-12-22" })).toContain("no charge until December 22, 2026, then $49/month");
  });

  it("when the month's free audits are used", async () => {
    const refused = new WaApiError("PRO_REQUIRED", "The free audits are used.", {
      status: 429, upgradeUrl: `${PORTAL}?plan=pro`, details: { reason: FREE_AUDIT_LIMIT_REASON, limit: "monthly_cap" },
    });
    const res = await runAudit({ domain: "acme.com" }, deps({
      apiKey: "wa_connected",
      subscriptions: fixedResolution({ tier: "free", verified: true, freeAudit: true }),
      client: { runAudit: vi.fn(async () => { throw refused; }) } as never,
    }, "oauth"));
    expect(!res.ok && res.error.message).toContain("The 3 free audits included this month are used");
    expect(!res.ok && res.error.message).toContain(`Website Auditor Pro includes 10 audits a day (${trialTerms()}).`);
    expect(!res.ok && res.error.upgrade_url).toContain("plan=pro");
  });
});
