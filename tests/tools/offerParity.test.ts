/**
 * ChatGPT and the Claude connector are told the same facts.
 *
 * What differs between them is what each directory lets a reply SELL, and only that: the Claude
 * connector's plan-boundary answers state the trial and price (upsellStyle "link": tests/http/
 * claudeConnector.test.ts pins it), ChatGPT's never do (info style; OpenAI plugin guidelines 5.1),
 * and a free account's monthly cap is worded neutrally on both (isDirectoryChannel). The feature,
 * the site, the competitor, the free audits left and when they come back, the link's cause and tool,
 * and the sample pointer are the same on both, for every tool. This pins that: a change that makes
 * one surface say less (or more) about the user's own situation than the other fails here.
 */
import { describe, it, expect, vi } from "vitest";
import { makeDeps } from "../helpers.js";
import { err, PLAN_REQUIRED_REASON, type ToolResult } from "../../src/tools/context.js";
import { FREE_AUDIT_LIMIT_REASON } from "../../src/api/errors.js";
import { withUpgradeOffer } from "../../src/tools/upgradeOffer.js";
import type { WaConfig } from "../../src/config.js";

const PORTAL = "https://api.website-auditor.io/admin_portal/";
const CHATGPT: Partial<WaConfig> = { upsellStyle: "info", upsellInfoUrl: PORTAL };
const CLAUDE: Partial<WaConfig> = { toolCopy: "neutral", linkChannel: "claude" };

const PRO_TOOLS = [
  "track_site", "list_tracked_sites", "get_monitoring_status", "get_changes", "untrack_site", "compare_competitors", "get_ai_visibility",
  "get_gtm_plan", "get_benchmark", "generate_schema", "list_fixes", "get_fix", "check_fix", "get_fix_facts", "confirm_facts", "run_audit",
];
const WITH_AUDIT = { site: "acme-bakery.internal", competitor: "Rival Ovens", trial_eligible: true, trial_charge_date: "2026-12-07", free_audits_left: 2, free_audits_reset: "2026-12-01" };
const WITHOUT_AUDIT = { site: null, competitor: null, trial_eligible: true, trial_charge_date: "2026-12-07", free_audits_left: 2, free_audits_reset: "2026-12-01" };

const plan = (): ToolResult<never> => err("PRO_REQUIRED", "generic", { upgrade_url: PORTAL, details: { reason: PLAN_REQUIRED_REASON } });
const cap = (): ToolResult<never> => err("PRO_REQUIRED", "generic", { upgrade_url: PORTAL, details: { reason: FREE_AUDIT_LIMIT_REASON, limit: "monthly_cap", resets_at: "2026-12-01T00:00:00.000Z" } });

async function ask(config: Partial<WaConfig>, tool: string, result: ToolResult<never>, facts: unknown) {
  const d = makeDeps({ config, client: { getUpgradeOffer: vi.fn(async () => ({ offer: facts })) } as never });
  const out = await withUpgradeOffer(result, { tool, args: {}, deps: d });
  if (out.ok) throw new Error("expected an error");
  return out.error as { message: string; upgrade_url: string; offer: Record<string, unknown> & { summary: string; upgrade_url: string } };
}
const params = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe("a plan boundary: the same facts on ChatGPT and the Claude connector", () => {
  for (const [label, facts] of [["with an audit on record", WITH_AUDIT], ["with none", WITHOUT_AUDIT]] as const) {
    it(`every Pro tool, ${label}`, async () => {
      for (const tool of PRO_TOOLS) {
        const gpt = await ask(CHATGPT, tool, plan(), facts);
        const claude = await ask(CLAUDE, tool, plan(), facts);
        // The same fields on the same terms.
        expect(Object.keys(gpt.offer).sort(), tool).toEqual(Object.keys(claude.offer).sort());
        for (const field of ["feature", "site", "competitor", "free_audits_left", "free_audits_reset"]) {
          expect(gpt.offer[field], `${tool}.${field}`).toEqual(claude.offer[field]);
        }
        // Each says the same thing about the site, and the same about the free audits that are left.
        const site = facts.site ?? "your site";
        expect(gpt.offer.summary, tool).toContain(site);
        expect(claude.offer.summary, tool).toContain(site);
        // (Not on run_audit: the allowance is what it is about, and its own cap words say it.)
        const said = tool !== "run_audit";
        expect(gpt.offer.summary.includes("You still have 2 free audits this month."), tool).toBe(said);
        expect(claude.offer.summary.includes("You still have 2 free audits this month."), tool).toBe(said);
        // The sample is a pointer for someone with nothing on record, on both, and only then.
        expect(gpt.message.includes("get_sample_audit"), tool).toBe(facts.site === null);
        expect(claude.message.includes("get_sample_audit"), tool).toBe(facts.site === null);
        // The link says the same cause and tool.
        const [g, c] = [params(gpt.upgrade_url), params(claude.upgrade_url)];
        expect(g.tool, tool).toBe(tool);
        expect(c.tool, tool).toBe(tool);
        expect(g.source ?? g.from).toBe(c.source ?? c.from);
        expect(gpt.upgrade_url, tool).toBe(gpt.offer.upgrade_url);
        expect(claude.upgrade_url, tool).toBe(claude.offer.upgrade_url);
      }
    });
  }

  it("the difference is the selling, and only that", async () => {
    const gpt = await ask(CHATGPT, "track_site", plan(), WITH_AUDIT);
    const claude = await ask(CLAUDE, "track_site", plan(), WITH_AUDIT);
    expect(claude.offer.trial_eligible).toBe(true);
    expect(claude.offer.trial_charge_date).toBe("2026-12-07");
    expect(claude.offer.summary).toMatch(/free trial/);
    expect(params(claude.upgrade_url).plan).toBe("pro");
    expect(gpt.offer.trial_eligible).toBeNull();
    expect(gpt.offer.trial_charge_date).toBeNull();
    expect(gpt.offer.summary).not.toMatch(/trial|\$\d|subscribe|upgrade/i);
    expect(params(gpt.upgrade_url).plan).toBeUndefined();
  });
});

describe("the monthly cap: worded alike on both", () => {
  it("the same sentence, the same reset day, no offer on either", async () => {
    const facts = { ...WITH_AUDIT, free_audits_left: 0 };
    const gpt = await ask(CHATGPT, "run_audit", cap(), facts);
    const claude = await ask(CLAUDE, "run_audit", cap(), facts);
    expect(gpt.offer.summary).toBe("The 3 free audits included this month are used; they reset on December 1, 2026 (UTC).");
    expect(claude.offer.summary).toBe(gpt.offer.summary);
    for (const e of [gpt, claude]) {
      expect(e.offer.trial_eligible).toBeNull();
      expect(e.offer.trial_charge_date).toBeNull();
      expect(params(e.upgrade_url).plan).toBeUndefined();
      expect(e.message).toContain("Plans are described at");
    }
  });
});
