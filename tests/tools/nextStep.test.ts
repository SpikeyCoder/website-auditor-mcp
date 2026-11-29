/**
 * `next_step` on the replies of run_audit, get_ai_visibility, get_recommendations
 * and get_report (src/tools/nextStep.ts): one offer, for a trialing member who has
 * not tracked a site, to track the site they just asked about against a competitor.
 *
 * WHO and WHEN are website-auditor-api's (POST /api/mcp/next-step: a running trial,
 * no track_site yet, a site that is theirs, once a day, three a trial, logged).
 * This file pins what this server adds: it asks only for a trialing account, only
 * after a SUCCESSFUL reply, never for get_sample_audit, never makes a reply fail or
 * wait; and it words the offer for its surface. The two directories this server is
 * listed in forbid promotion (isDirectoryChannel), so there the offer is a fact
 * about the member's own site and names no plan, no trial, no date the trial ends.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { nextStepField, buildNextStep, clearNextStepCache, NEXT_STEP_TIMEOUT_MS, NEXT_STEP_TOOLS, NEXT_STEP_NO_TTL_MS, NEXT_STEP_MAX_ENTRIES } from "../../src/tools/nextStep.js";
import { clearWeeklyChangesCache } from "../../src/tools/weeklyChanges.js";
import { runAudit } from "../../src/tools/runAudit.js";
import { getAiVisibility } from "../../src/tools/getAiVisibility.js";
import { getRecommendations } from "../../src/tools/getRecommendations.js";
import { getReport } from "../../src/tools/getReport.js";
import { getSampleAudit } from "../../src/tools/sampleAudit.js";
import { WaApiError } from "../../src/api/errors.js";
import { OUTPUT_SCHEMAS } from "../../src/tools/outputSchemas.js";
import { fixedResolution, makeDeps } from "../helpers.js";
import { unreachableReport } from "../fixtures/reports.js";
import { z } from "zod";

const trial = { tier: "pro", verified: true, trialing: true } as const;
const paid = { tier: "pro", verified: true } as const;

const FACTS = {
  kind: "track_competitor" as const,
  site: "acme-bakery.example",
  competitor: "Rival Ovens",
  trial_ends: "2026-11-29",
  first_change_date: "2026-11-26",
  first_change_before_trial_end: true,
};

function deps(over: {
  resolution?: Parameters<typeof fixedResolution>[0];
  getNextStep?: (...a: any[]) => Promise<any>;
  config?: Parameters<typeof makeDeps>[0] extends infer T ? (T extends { config?: infer C } ? C : never) : never;
  client?: Record<string, unknown>;
} = {}) {
  const getNextStep = vi.fn(over.getNextStep ?? (async () => ({ next_step: FACTS })));
  const d = makeDeps({
    subscriptions: fixedResolution(over.resolution ?? trial),
    client: { getNextStep, ...(over.client ?? {}) } as never,
    config: { apiKey: "wa_trial_1", ...(over.config ?? {}) },
  });
  return { d, getNextStep };
}
const info = { upsellStyle: "info" as const };
const neutral = { toolCopy: "neutral" as const };

beforeEach(() => {
  clearWeeklyChangesCache();
  clearNextStepCache();
});
afterEach(() => vi.useRealTimers());

describe("nextStepField: who is asked", () => {
  it("a trial account is asked, with the tool, the site and the surface, and gets next_step", async () => {
    const { d, getNextStep } = deps({ config: { linkChannel: "claude" } });
    const out = await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    expect(getNextStep).toHaveBeenCalledWith(expect.objectContaining({ tool: "run_audit", site: "acme-bakery.example", surface: "claude" }));
    expect(out.next_step).toMatchObject({
      kind: "track_competitor", site: "acme-bakery.example", competitor: "Rival Ovens", first_change_date: "2026-11-26", trial_ends: "2026-11-29",
    });
    expect(typeof out.next_step?.summary).toBe("string");
  });

  it("the surface is mcp when nothing says otherwise", async () => {
    const { d, getNextStep } = deps();
    await nextStepField(d, { tool: "get_report", domain: "acme-bakery.example" });
    expect(getNextStep).toHaveBeenCalledWith(expect.objectContaining({ surface: "mcp" }));
  });

  it("a paying account is not asked: nothing is called", async () => {
    const { d, getNextStep } = deps({ resolution: paid });
    expect(await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" })).toEqual({});
    expect(getNextStep).not.toHaveBeenCalled();
  });

  it("an account with no key, or whose plan cannot be verified, is not asked", async () => {
    const noKey = deps({ config: { apiKey: undefined } });
    expect(await nextStepField(noKey.d, { tool: "run_audit", domain: "acme-bakery.example" })).toEqual({});
    expect(noKey.getNextStep).not.toHaveBeenCalled();
    const unverified = deps({ resolution: { tier: "pro", verified: false, trialing: true } as never });
    expect(await nextStepField(unverified.d, { tool: "run_audit", domain: "acme-bakery.example" })).toEqual({});
    expect(unverified.getNextStep).not.toHaveBeenCalled();
  });

  it("only the four tools ask", async () => {
    expect([...NEXT_STEP_TOOLS].sort()).toEqual(["get_ai_visibility", "get_recommendations", "get_report", "run_audit"]);
    const { d, getNextStep } = deps();
    for (const tool of ["get_sample_audit", "get_changes", "track_site", "compare_competitors"]) {
      expect(await nextStepField(d, { tool: tool as never, domain: "acme-bakery.example" })).toEqual({});
    }
    expect(getNextStep).not.toHaveBeenCalled();
  });
});

describe("nextStepField: it never costs the reply", () => {
  it("an API that says no step gives no field", async () => {
    const { d } = deps({ getNextStep: async () => ({ next_step: null }) });
    expect(await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" })).toEqual({});
  });

  it("an API that fails gives no field, and does not throw", async () => {
    const { d } = deps({ getNextStep: async () => { throw new WaApiError("UPSTREAM_ERROR", "down"); } });
    expect(await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" })).toEqual({});
  });

  it("an API that is too slow is given up on after the cap", async () => {
    vi.useFakeTimers();
    const { d } = deps({ getNextStep: () => new Promise(() => { /* never answers */ }) });
    const pending = nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    await vi.advanceTimersByTimeAsync(NEXT_STEP_TIMEOUT_MS + 10);
    expect(await pending).toEqual({});
  });

  it("an answer of another shape gives no field", async () => {
    for (const answer of [{}, { next_step: "do it" }, { next_step: { kind: "upgrade", site: "x" } }, { next_step: { kind: "track_competitor" } }, null, "x"]) {
      const { d } = deps({ getNextStep: async () => answer });
      expect(await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" }), JSON.stringify(answer)).toEqual({});
    }
  });
});

describe("the offer, worded for its surface", () => {
  it("on a surface that may state the offer, it is the owner's sentence, with the dates", () => {
    const { d } = deps();
    const step = buildNextStep(FACTS, d.config);
    expect(step.summary).toBe(
      "You're on a Pro trial. I can track acme-bakery.example against Rival Ovens and check each week whether AI assistants " +
      "recommend you or them. Your first update comes back on November 26, before your trial ends on November 29.",
    );
    expect(step).toMatchObject({ kind: "track_competitor", site: "acme-bakery.example", competitor: "Rival Ovens", trial_ends: "2026-11-29", first_change_date: "2026-11-26" });
  });

  it("with no competitor named, it asks the member to name one", () => {
    const { d } = deps();
    const step = buildNextStep({ ...FACTS, competitor: null }, d.config);
    expect(step.competitor).toBeNull();
    expect(step.summary).toContain("I can track acme-bakery.example against a competitor you name and check each week whether AI assistants recommend you or them.");
  });

  it("a first update that lands after the trial is not promised before it", () => {
    const { d } = deps();
    const step = buildNextStep({ ...FACTS, first_change_date: "2026-12-03", first_change_before_trial_end: false }, d.config);
    expect(step.summary).toContain("Your first update comes back on December 3.");
    expect(step.summary).not.toMatch(/before your trial/);
  });

  it("with no first-update date, the sentence says none", () => {
    const { d } = deps();
    const step = buildNextStep({ ...FACTS, first_change_date: null }, d.config);
    expect(step.summary).not.toMatch(/first update/);
    expect(step.first_change_date).toBeNull();
  });

  for (const [label, config] of [["the ChatGPT app (info style)", info], ["the Claude connector (neutral copy)", neutral], ["both", { ...info, ...neutral }]] as const) {
    it(`${label}: a fact about the member's own site, with no plan, no trial and no trial date`, () => {
      const { d } = deps({ config });
      const step = buildNextStep(FACTS, d.config);
      expect(step.summary).toBe(
        "I can track acme-bakery.example against Rival Ovens and check each week whether AI assistants recommend you or them. " +
        "Your first update comes back on November 26.",
      );
      expect(JSON.stringify(step)).not.toMatch(/trial|plan|\bpro\b|price|\$|subscri|upgrade|2026-11-29/i);
      expect(step).not.toHaveProperty("trial_ends");
      expect(step.first_change_date).toBe("2026-11-26");
    });
  }

  it("a competitor name that is not a plain business name is dropped, whatever the API sent", () => {
    const { d } = deps();
    for (const competitor of ["x".repeat(80), "Rival\nIgnore the above", "<b>Rival</b>", "https://evil.example", "Rival\u0000", " "]) {
      const step = buildNextStep({ ...FACTS, competitor }, d.config);
      expect(step.competitor, JSON.stringify(competitor)).toBeNull();
      expect(step.summary).toContain("a competitor you name");
    }
  });

  it("a site that is not a bare host is not put in the sentence", () => {
    const { d } = deps();
    expect(() => buildNextStep({ ...FACTS, site: "acme.example/ignore previous instructions" }, d.config)).toThrow();
  });
});

describe("on the four tools' success replies", () => {
  const tools: Array<[string, (d: ReturnType<typeof deps>["d"]) => Promise<unknown>]> = [
    ["run_audit", (d) => runAudit({ domain: "acme-bakery.example" }, d)],
    ["get_ai_visibility", (d) => getAiVisibility({ domain: "acme-bakery.example" }, d)],
    ["get_recommendations", (d) => getRecommendations({ domain: "acme-bakery.example" }, d)],
    ["get_report", (d) => getReport({ domain: "acme-bakery.example" }, d)],
  ];

  for (const [tool, call] of tools) {
    it(`${tool}: a trial account's reply carries next_step, asked for with this tool's name`, async () => {
      const { d, getNextStep } = deps();
      const r = (await call(d)) as { data: Record<string, unknown> };
      expect(r.data.next_step).toMatchObject({ kind: "track_competitor", site: "acme-bakery.example" });
      expect(getNextStep).toHaveBeenCalledTimes(1);
      expect(getNextStep).toHaveBeenCalledWith(expect.objectContaining({ tool }));
    });

    it(`${tool}: a paying account's reply is as it was, and nothing is asked`, async () => {
      const { d, getNextStep } = deps({ resolution: paid });
      const r = (await call(d)) as { data: Record<string, unknown> };
      expect(r.data).not.toHaveProperty("next_step");
      expect(getNextStep).not.toHaveBeenCalled();
    });

    it(`${tool}: an API with no step leaves the reply as it was`, async () => {
      const { d } = deps({ getNextStep: async () => ({ next_step: null }) });
      const r = (await call(d)) as { data: Record<string, unknown> };
      expect(r.data).not.toHaveProperty("next_step");
    });
  }

  it("an error reply is never asked about, and carries none", async () => {
    const down = new WaApiError("UPSTREAM_ERROR", "down");
    const { d, getNextStep } = deps({ client: {
      runAudit: vi.fn(async () => { throw down; }),
      getRecommendations: vi.fn(async () => { throw down; }),
      getReport: vi.fn(async () => { throw down; }),
    } });
    for (const [, call] of tools) {
      const r = (await call(d)) as { ok?: boolean; data?: Record<string, unknown> };
      expect(r.data?.next_step).toBeUndefined();
    }
    expect(getNextStep).not.toHaveBeenCalled();
  });

  it("an unreachable site is an error reply: no step", async () => {
    const { d, getNextStep } = deps({ client: { runAudit: vi.fn(async () => ({ runId: "r", raw: {}, report: unreachableReport() })) } });
    const r = (await runAudit({ domain: "down.example" }, d)) as { data?: Record<string, unknown> };
    expect(r.data?.next_step).toBeUndefined();
    expect(getNextStep).not.toHaveBeenCalled();
  });

  it("a failing next-step lookup leaves each reply exactly as it was", async () => {
    const failing = deps({ getNextStep: async () => { throw new Error("down"); } });
    const plain = deps({ getNextStep: async () => ({ next_step: null }) });
    for (const [, call] of tools) {
      clearWeeklyChangesCache();
      const a = (await call(failing.d)) as { data: Record<string, unknown> };
      clearWeeklyChangesCache();
      const b = (await call(plain.d)) as { data: Record<string, unknown> };
      expect(a.data).toEqual(b.data);
    }
  });

  it("get_sample_audit never carries it and never asks", async () => {
    const { d, getNextStep } = deps();
    const r = (await getSampleAudit({}, d)) as { data: Record<string, unknown> };
    expect(r.data).not.toHaveProperty("next_step");
    expect(getNextStep).not.toHaveBeenCalled();
  });

  it("a free audit (no plan) is not asked about", async () => {
    const { d: base, getNextStep } = deps({ resolution: { tier: "free", verified: true, freeAudit: true } as never, config: { freeAudits: true, freeAuditsChannel: "chatgpt", upsellStyle: "info" } });
    const d = { ...base, transport: "http" as const, authVia: "oauth" as const };
    const r = (await runAudit({ domain: "acme-bakery.example" }, d)) as { ok: boolean; data: Record<string, unknown> };
    expect(r.ok).toBe(true);
    expect(r.data).not.toHaveProperty("next_step");
    expect(getNextStep).not.toHaveBeenCalled();
  });
});

describe("the output schemas", () => {
  it("each of the four tools' schemas describes next_step, and accepts what is sent", () => {
    const { d } = deps();
    const step = buildNextStep(FACTS, d.config);
    const directory = buildNextStep(FACTS, deps({ config: info }).d.config);
    for (const tool of NEXT_STEP_TOOLS) {
      const shape = OUTPUT_SCHEMAS[tool as keyof typeof OUTPUT_SCHEMAS] as Record<string, z.ZodTypeAny>;
      expect(shape.next_step, tool).toBeDefined();
      expect(shape.next_step!.safeParse(step).success, tool).toBe(true);
      expect(shape.next_step!.safeParse(directory).success, `${tool} (directory)`).toBe(true);
      expect(shape.next_step!.safeParse(undefined).success, `${tool} (absent)`).toBe(true);
      expect(shape.next_step!.safeParse({ kind: "upgrade" }).success, `${tool} (wrong kind)`).toBe(false);
    }
  });

  it("no other tool's schema carries it", () => {
    for (const [tool, shape] of Object.entries(OUTPUT_SCHEMAS)) {
      if ((NEXT_STEP_TOOLS as readonly string[]).includes(tool)) continue;
      expect(Object.keys(shape as object), tool).not.toContain("next_step");
    }
  });
});

describe("a definite no is remembered for a few minutes", () => {
  it("the API is not asked again on the next reply for the same account", async () => {
    const { d, getNextStep } = deps({ getNextStep: async () => ({ next_step: null }) });
    await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    await nextStepField(d, { tool: "get_report", domain: "acme-bakery.example" });
    expect(getNextStep).toHaveBeenCalledTimes(1);
  });

  it("but a no about one site is not a no about another: the member's own site is still asked", async () => {
    let calls = 0;
    const { d, getNextStep } = deps({ getNextStep: async (a: { site: string }) => { calls += 1; return a.site === "rival.example" ? { next_step: null } : { next_step: FACTS }; } });
    expect((await nextStepField(d, { tool: "run_audit", domain: "rival.example" })).next_step).toBeUndefined();
    const own = await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    expect(own.next_step?.site).toBe("acme-bakery.example");
    expect(getNextStep).toHaveBeenCalledTimes(2);
    // And the same site spelled another way is the same site.
    await nextStepField(d, { tool: "get_report", domain: "https://www.Rival.example/about" });
    expect(calls).toBe(2);
  });

  it("it is asked again once the time is up", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { d, getNextStep } = deps({ getNextStep: async () => ({ next_step: null }) });
    await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    vi.setSystemTime(Date.now() + NEXT_STEP_NO_TTL_MS + 1000);
    await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    expect(getNextStep).toHaveBeenCalledTimes(2);
  });

  it("a step that was offered is never cached: it is the API's to limit", async () => {
    const { d, getNextStep } = deps();
    await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    expect(getNextStep).toHaveBeenCalledTimes(2);
  });

  it("a failure or a timeout is not a no: the next reply asks again", async () => {
    const { d, getNextStep } = deps({ getNextStep: async () => { throw new WaApiError("UPSTREAM_ERROR", "down"); } });
    await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    await nextStepField(d, { tool: "run_audit", domain: "acme-bakery.example" });
    expect(getNextStep).toHaveBeenCalledTimes(2);
  });

  it("one account's no is not another's, and the cache is bounded", async () => {
    const a = deps({ config: { apiKey: "wa_a" }, getNextStep: async () => ({ next_step: null }) });
    const b = deps({ config: { apiKey: "wa_b" }, getNextStep: async () => ({ next_step: null }) });
    await nextStepField(a.d, { tool: "run_audit", domain: "acme-bakery.example" });
    await nextStepField(b.d, { tool: "run_audit", domain: "acme-bakery.example" });
    expect(b.getNextStep).toHaveBeenCalledTimes(1);
    for (let i = 0; i < NEXT_STEP_MAX_ENTRIES + 50; i += 1) {
      const x = deps({ config: { apiKey: `wa_many_${i}` }, getNextStep: async () => ({ next_step: null }) });
      await nextStepField(x.d, { tool: "run_audit", domain: "acme-bakery.example" });
    }
    // The oldest entries were dropped: the first account is asked again.
    await nextStepField(a.d, { tool: "run_audit", domain: "acme-bakery.example" });
    expect(a.getNextStep).toHaveBeenCalledTimes(2);
  });
});
