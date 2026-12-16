/**
 * check_upgrade_status says what a free account has and what the plan adds.
 *
 * It told a never-subscribed account "there is no free API tier", which is false for a
 * ChatGPT or Claude connection (3 free audits a UTC month) and was the reply the model
 * read before it decided whether to run an audit at all. It now states the allowance
 * (3 audits a month, how many are left, when they come back) from the same facts as a
 * PRO_REQUIRED reply (website-auditor-api's POST /api/mcp/upgrade-offer), and, where a
 * server may make an offer (upgradeOffer.ts mayPromote), the trial.
 *
 * Its link says where it came from: ?source=mcp-status&tool=check_upgrade_status, and
 * &plan=pro on the replies that make an offer.
 */
import { describe, it, expect, vi } from "vitest";
import { checkUpgradeStatus } from "../../src/tools/checkUpgradeStatus.js";
import { makeDeps, fixedResolution } from "../helpers.js";
import { PRICE } from "../../src/tools/upgrade.js";
import type { ToolDeps } from "../../src/tools/context.js";
import type { WaConfig } from "../../src/config.js";

const PORTAL = "https://api.website-auditor.io/admin_portal/";
const INFO_URL = "https://website-auditor.io";
const STATUS_LINK = `${PORTAL}?source=mcp-status&tool=check_upgrade_status`;

const ELIGIBLE = { site: null, competitor: null, trial_eligible: true, trial_charge_date: "2026-12-07", free_audits_left: null, free_audits_reset: null };

function deps(over: {
  sub?: Record<string, unknown>;
  facts?: unknown;
  getUpgradeOffer?: (...a: any[]) => Promise<any>;
  config?: Partial<WaConfig>;
  free?: boolean;
} = {}): { d: ToolDeps; getUpgradeOffer: ReturnType<typeof vi.fn> } {
  const getUpgradeOffer = vi.fn(over.getUpgradeOffer ?? (async () => ({ offer: over.facts === undefined ? ELIGIBLE : over.facts })));
  const getSubscription = vi.fn(async () => ({ tier: "free" as const, status: "none", ...(over.sub ?? {}) }));
  const base = makeDeps({
    config: over.config,
    client: { getSubscription, getUpgradeOffer } as never,
    ...(over.free ? { subscriptions: fixedResolution({ tier: "free", verified: true, freeAudit: true }) } : {}),
  });
  return { d: over.free ? { ...base, transport: "http", authVia: "oauth" } : base, getUpgradeOffer };
}
async function status(over: Parameters<typeof deps>[0] = {}) {
  const { d, getUpgradeOffer } = deps(over);
  const res = await checkUpgradeStatus({}, d);
  if (!res.ok) throw new Error(`unexpected error: ${res.error.message}`);
  return { data: res.data, getUpgradeOffer };
}

describe("a never-subscribed account on a server that may make an offer", () => {
  it("no longer says there is no free tier, and offers the trial with its terms and the day of the first charge", async () => {
    const { data, getUpgradeOffer } = await status();
    expect(data.message).not.toMatch(/no free API tier/i);
    expect(data.message).toMatch(/^No active subscription — audits and every other tool are locked, except get_recommendations/);
    expect(data.message).toContain(`Start a 7-day free trial at ${STATUS_LINK}&plan=pro`);
    expect(data.message).toContain("no charge until December 7, 2026");
    expect(data.message).toContain(PRICE);
    expect(data.upgrade_url).toBe(`${STATUS_LINK}&plan=pro`);
    expect(getUpgradeOffer).toHaveBeenCalledWith({ tool: "check_upgrade_status", timeoutMs: expect.any(Number) });
  });

  it("an account that used a trial in the last 12 months is told the price, not a trial", async () => {
    const { data } = await status({ facts: { ...ELIGIBLE, trial_eligible: false, trial_charge_date: null } });
    expect(data.message).toContain(`Subscribe at ${STATUS_LINK}&plan=pro`);
    expect(data.message).toContain(`${PRICE}, billed from today`);
    expect(data.message).not.toMatch(/free trial/i);
  });

  it("facts that cannot be had leave the words as the account's own trial terms say they depend", async () => {
    for (const getUpgradeOffer of [async () => { throw new Error("down"); }, async () => ({})]) {
      const { data } = await status({ getUpgradeOffer });
      expect(data.message).not.toMatch(/no free API tier/i);
      expect(data.message).toContain("7-day free trial for eligible new customers, then");
      expect(data.message).toContain(`${STATUS_LINK}&plan=pro`);
    }
  });
});

describe("a lapsed subscription", () => {
  const lapsed = { status: "canceled" };

  it("keeps the wording accurate: no 'no free tier', and the trial only as the account's own terms allow", async () => {
    const eligible = (await status({ sub: lapsed })).data.message;
    expect(eligible).toMatch(/^Subscription lapsed \(status: canceled\) — audits and every other tool are locked/);
    expect(eligible).not.toMatch(/no free API tier/i);
    expect(eligible).toContain(`Resubscribe at ${STATUS_LINK}&plan=pro`);
    expect(eligible).toContain("a 7-day free trial is available, with no charge until December 7, 2026");
    const used = (await status({ sub: lapsed, facts: { ...ELIGIBLE, trial_eligible: false, trial_charge_date: null } })).data.message;
    expect(used).toContain("billing starts immediately");
    expect(used).not.toMatch(/free trial is available/i);
    const unknown = (await status({ sub: lapsed, facts: null })).data.message;
    expect(unknown).toContain("only available if your last one began more than 12 months ago");
  });
});

describe("a free ChatGPT or Claude connection", () => {
  const left = (n: number) => ({ ...ELIGIBLE, free_audits_left: n, free_audits_reset: "2026-12-01" });

  it("ChatGPT (info style): the allowance as a fact, where plans are described, and nothing that sells", async () => {
    const config = { upsellStyle: "info" as const, upsellInfoUrl: INFO_URL, freeAudits: true };
    const some = (await status({ free: true, sub: { freeAudits: true }, config, facts: left(2) })).data;
    expect(some.message).toContain("You have 2 of 3 free audits left this month; they reset on December 1, 2026 (UTC).");
    expect(some.message).toContain("can run run_audit and get_ai_visibility");
    expect(some.message).toContain("Plans are described at");
    // (Without its link: the link names the tool, check_upgrade_status.)
    expect(some.message.replace(/https?:\S+/g, "")).not.toMatch(/\$\d|\/month|trial|subscribe|upgrade|checkout|card|charge/i);
    expect(some.upgrade_url).toBe(`${INFO_URL}/?source=mcp-status&tool=check_upgrade_status`);
    const spent = (await status({ free: true, sub: { freeAudits: true }, config, facts: left(0) })).data;
    expect(spent.message).toContain("The 3 free audits included this month are used; they reset on December 1, 2026 (UTC).");
    // An answer without the facts says what it always did, without a made-up count.
    const none = (await status({ free: true, sub: { freeAudits: true }, config, facts: null })).data;
    expect(none.message).not.toMatch(/You have \d of 3/);
    expect(none.message).toContain("can run run_audit and get_ai_visibility");
  });

  it("the Claude connector (link style): the allowance, and the trial a link-style answer may state", async () => {
    const config = { toolCopy: "neutral" as const, linkChannel: "claude" as const, freeAudits: true };
    const { data } = await status({ free: true, sub: { freeAudits: true }, config, facts: left(1) });
    expect(data.message).toContain("You have 1 of 3 free audits left this month; they reset on December 1, 2026 (UTC).");
    expect(data.message).toContain(`Start a 7-day free trial at ${STATUS_LINK}&plan=pro`);
    expect(data.message).toContain("no charge until December 7, 2026");
  });
});

describe("what is not asked, and what is tagged", () => {
  it("a member is not asked for facts about an offer, and their link says where it came from", async () => {
    for (const sub of [{ tier: "pro", status: "active", current_period_end: "2026-12-26T00:00:00Z" }, { tier: "pro", status: "trialing", current_period_end: "2026-12-07T00:00:00Z" }]) {
      const { data, getUpgradeOffer } = await status({ sub });
      expect(getUpgradeOffer).not.toHaveBeenCalled();
      expect(data.upgrade_url).toBe(STATUS_LINK);
    }
  });

  it("no key: no facts either, and the link is tagged", async () => {
    const { d, getUpgradeOffer } = deps({ config: { apiKey: undefined } });
    const res = await checkUpgradeStatus({}, d);
    expect(res.ok && res.data.upgrade_url).toBe(STATUS_LINK);
    expect(getUpgradeOffer).not.toHaveBeenCalled();
  });

  it("a configured source is kept, with the cause beside it", async () => {
    const { data } = await status({ config: { upgradeUrl: `${PORTAL}?source=chatgpt` } });
    const url = new URL(data.upgrade_url);
    expect(url.searchParams.get("source")).toBe("chatgpt");
    expect(url.searchParams.get("from")).toBe("mcp-status");
  });
});
