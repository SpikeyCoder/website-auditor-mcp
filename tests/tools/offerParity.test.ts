/**
 * ChatGPT and the Claude connector are told the same facts.
 *
 * What differs between them is what each directory lets a reply SELL, and only that: the Claude
 * connector's plan-boundary answers state the trial and price (upsellStyle "link": tests/http/
 * claudeConnector.test.ts pins it), ChatGPT's never do (info style; OpenAI plugin guidelines 5.1),
 * and a free account's monthly cap follows the same split (capStatesOffer). The feature,
 * the site, the competitor, the free audits left and when they come back, the link's cause and tool,
 * and the sample pointer are the same on both, for every tool. This pins that: a change that makes
 * one surface say less (or more) about the user's own situation than the other fails here.
 */
import { describe, it, expect, vi } from "vitest";
import { makeDeps, fixedResolution } from "../helpers.js";
import { NEEDS_A_PLAN } from "../fixtures/planClaims.js";
import { err, gateKeyedTool, PLAN_REQUIRED_REASON, FREE_AUDITS_CLAUSE, FREE_MONTHLY_AUDITS, type ToolDeps, type ToolResult } from "../../src/tools/context.js";
import { FREE_AUDIT_LIMIT_REASON } from "../../src/api/errors.js";
import { withUpgradeOffer } from "../../src/tools/upgradeOffer.js";
import { checkUpgradeStatus } from "../../src/tools/checkUpgradeStatus.js";
import { getSampleAudit } from "../../src/tools/sampleAudit.js";
import { SERVED_TOOLS, descriptionFor } from "../../src/tools/registry.js";
import { buildInstructions } from "../../src/mcp/instructions.js";
import type { WaConfig } from "../../src/config.js";

const PORTAL = "https://api.website-auditor.io/admin_portal/";
const CHATGPT: Partial<WaConfig> = { upsellStyle: "info", upsellInfoUrl: PORTAL };
const CLAUDE: Partial<WaConfig> = { toolCopy: "neutral", linkChannel: "claude", freeAuditsChannel: "claude" };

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

describe("the monthly cap: the same facts on both, the offer only on the Claude connector", () => {
  it("the same reset day; ChatGPT neutral, the Claude connector states the trial and links the Pro paywall", async () => {
    const facts = { ...WITH_AUDIT, free_audits_left: 0 };
    const gpt = await ask(CHATGPT, "run_audit", cap(), facts);
    const claude = await ask(CLAUDE, "run_audit", cap(), facts);
    expect(gpt.offer.summary).toBe("The 3 free audits included this month are used; they reset on December 1, 2026 (UTC).");
    expect(gpt.offer.trial_eligible).toBeNull();
    expect(gpt.offer.trial_charge_date).toBeNull();
    expect(params(gpt.upgrade_url).plan).toBeUndefined();
    expect(gpt.message).toContain("Plans are described at");
    expect(claude.offer.summary).toContain("3 free audits");
    expect(claude.offer.summary).toContain("December 1, 2026 (UTC)");
    expect(claude.offer.summary).toMatch(/7-day free trial/);
    expect(claude.offer.trial_eligible).toBe(true);
    expect(params(claude.offer.upgrade_url).plan).toBe("pro");
    expect(params(claude.offer.upgrade_url).source).toBe("mcp-limit");
    for (const field of ["feature", "site", "free_audits_left", "free_audits_reset"]) {
      expect(gpt.offer[field], field).toEqual(claude.offer[field]);
    }
  });
});

/**
 * The free allowance, said alike. Where free audits exist (config.freeAudits) every surface that used to say audits
 * "need a plan" says the allowance instead, and ChatGPT and the Claude connector say the SAME allowance: the same
 * number, from the same constant, as the monthly-cap answer above. What differs is what each directory lets the
 * second half say (tests/tools/freeAllowanceWording.test.ts has the words): ChatGPT, what the free audits leave out
 * (OpenAI 5.1: no plan on offer); the Claude connector, "Pro adds weekly tracking".
 */
describe("the free allowance: the same on ChatGPT and the Claude connector", () => {
  const FLAGGED = (c: Partial<WaConfig>): Partial<WaConfig> => ({
    ...c, freeAudits: true, oauthIssuer: "https://api.website-auditor.io", oauthResourceUrl: "https://mcp.website-auditor.io/mcp",
  });
  const connected = (config: Partial<WaConfig>, over: { apiKey?: string | undefined; status?: string } = {}): ToolDeps => ({
    ...makeDeps({
      config: { ...FLAGGED(config), apiKey: over.apiKey },
      subscriptions: fixedResolution({ tier: over.apiKey ? "free" : "none", verified: true }),
      client: {
        getSubscription: vi.fn(async () => ({ tier: "free" as const, status: over.status ?? "canceled" })),
        getUpgradeOffer: vi.fn(async () => ({ offer: WITHOUT_AUDIT })),
      } as never,
    }),
    transport: "http",
    authVia: over.apiKey ? "oauth" : undefined,
  });
  const spec = (name: string) => SERVED_TOOLS.find((t) => t.name === name)!;
  const style = (c: Partial<WaConfig>) => c.upsellStyle ?? "link";
  const copy = (c: Partial<WaConfig>) => c.toolCopy ?? "full";

  /** The Claude connector's own words for the second half, per kind of text (see freeAllowance). */
  const claudeSays = (kind: "answer" | "copy") =>
    kind === "answer"
      ? new RegExp(`${FREE_AUDITS_CLAUSE} on an account connected through Claude that has no plan; Pro( \\([^)]*\\))? adds weekly tracking of a site and more`)
      : new RegExp(`${FREE_AUDITS_CLAUSE} on an account connected through Claude that has no plan; weekly tracking of a site and more need a Website Auditor subscription`);
  /** Every text that says the allowance, per surface. The answers a surface gives may name the plan; its descriptions and instructions are what a directory reviews. */
  const texts: Record<string, { kind: "answer" | "copy"; say: (c: Partial<WaConfig>) => Promise<string> }> = {
    "check_upgrade_status, nothing connected": { kind: "answer", say: async (c) => {
      const res = await checkUpgradeStatus({}, connected(c));
      return res.ok ? res.data.message : res.error.message;
    } },
    "the sample audit's note": { kind: "answer", say: async (c) => {
      const res = await getSampleAudit({}, connected(c));
      return res.ok ? res.data.note : res.error.message;
    } },
    "the first-connection AUTH_REQUIRED": { kind: "answer", say: async (c) => {
      const res = await gateKeyedTool(connected(c));
      return res && !res.ok ? res.error.message : "";
    } },
    "the server instructions": { kind: "copy", say: async (c) => buildInstructions("https://x/", style(c), "http", true, copy(c), true) },
    "get_sample_audit's description": { kind: "copy", say: async (c) => descriptionFor(spec("get_sample_audit"), style(c), copy(c), true) },
  };
  /** The tools that run an audit say the allowance only: what a plan adds is not about them (their own suffix). */
  const clauseOnly: Record<string, (c: Partial<WaConfig>) => Promise<string>> = {
    "run_audit's description": async (c) => descriptionFor(spec("run_audit"), style(c), copy(c), true),
    "get_ai_visibility's description": async (c) => descriptionFor(spec("get_ai_visibility"), style(c), copy(c), true),
  };
  for (const [where, { say }] of Object.entries(texts)) {
    it(`${where}: the same allowance, the same number, no claim that audits need a plan`, async () => {
      const [gpt, claude] = [await say(CHATGPT), await say(CLAUDE)];
      for (const text of [gpt, claude]) {
        // The clause, from the constant, and nowhere an audit is said to need a plan.
        expect(text, where).toContain(FREE_AUDITS_CLAUSE);
        expect(text, where).toContain("weekly tracking of a site and more");
        expect(text, where).not.toMatch(NEEDS_A_PLAN);
      }
      // The same number on both, and the one the monthly cap's answer states.
      const said = (t: string) => Number(/(\d+) audits a month are free/.exec(t)![1]);
      expect(said(gpt), where).toBe(said(claude));
      expect(said(gpt), where).toBe(FREE_MONTHLY_AUDITS);
    });
  }

  for (const [where, say] of Object.entries(clauseOnly)) {
    it(`${where}: the same clause on both, and no claim that it requires a plan`, async () => {
      const [gpt, claude] = [await say(CHATGPT), await say(CLAUDE)];
      for (const text of [gpt, claude]) {
        expect(text, where).toContain(`${FREE_AUDITS_CLAUSE} on an account connected through`);
        expect(text, where).not.toMatch(/Requires a Website Auditor|audits? (also )?(needs?|requires?) (a|an)\b|are locked/i);
      }
    });
  }

  it("the allowance and the monthly cap's answer state the same number of free audits", async () => {
    const capped = await ask(CLAUDE, "run_audit", cap(), { ...WITH_AUDIT, free_audits_left: 0 });
    expect(Number(/(\d+) free audits/.exec(capped.offer.summary)![1])).toBe(FREE_MONTHLY_AUDITS);
    expect(FREE_AUDITS_CLAUSE).toBe(`${FREE_MONTHLY_AUDITS} audits a month are free`);
  });

  it("they differ in the second half only: ChatGPT says what the free audits leave out, the Claude connector what Pro adds (in an answer) or what needs a subscription (in its reviewed copy)", async () => {
    for (const [where, { kind, say }] of Object.entries(texts)) {
      const [gpt, claude] = [await say(CHATGPT), await say(CLAUDE)];
      expect(gpt, where).toContain(`${FREE_AUDITS_CLAUSE} on an account connected through ChatGPT that has no plan; weekly tracking of a site and more are not included in the free audits`);
      expect(gpt, where).not.toMatch(/\bPro\b/);
      expect(claude, where).toMatch(claudeSays(kind));
    }
  });
});
