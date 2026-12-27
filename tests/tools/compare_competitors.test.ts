import { describe, it, expect, vi, afterEach } from "vitest";
import { compareCompetitors, TOOL_CALL_BUDGET_MS } from "../../src/tools/compareCompetitors.js";
import { AFTER_AUDIT_MS } from "../../src/config.js";
import { makeDeps, makeQuotaClient } from "../helpers.js";
import { reachableReport, unreachableReport } from "../fixtures/reports.js";
import { InMemoryAuditCache } from "../../src/auth/auditCache.js";
import { toAiVisibility } from "../../src/api/mappers.js";
import type { AuditReport, RateLimit } from "../../src/api/types.js";
import type { AuditResponse } from "../../src/api/client.js";

function reportFor(domain: string): AuditReport {
  const report = reachableReport({ base_url: `https://${domain}` });
  if (domain === "rival.com") {
    report.ai_visibility.overall_score = 80;
    report.ai_visibility.platform_scores!.ChatGPT!.score = 90;
    report.ai_visibility.platform_scores!.Claude!.score = 70;
  }
  return report;
}

describe("compare_competitors [Pro] — gating & basics", () => {
  it("non-pro -> PRO_REQUIRED with upgrade URL (does not run)", async () => {
    const runAudit = vi.fn();
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      makeDeps({ tier: "free", client: { runAudit } }),
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("PRO_REQUIRED");
    expect(runAudit).not.toHaveBeenCalled();
  });

  it("rejects an empty competitor list (INVALID_INPUT)", async () => {
    const res = await compareCompetitors(
      { domain: "example.com", competitors: [] },
      makeDeps({ tier: "pro" }),
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("INVALID_INPUT");
  });

  it("primary domain unreachable -> UNREACHABLE_DOMAIN", async () => {
    const runAudit = vi.fn(async ({ domain }: { domain: string }): Promise<AuditResponse> =>
      domain === "example.com"
        ? { runId: "x", report: unreachableReport(), raw: {} }
        : { runId: "y", report: reportFor(domain), raw: {} },
    );
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("UNREACHABLE_DOMAIN");
    // Stopped at the member's own site: no competitor was audited. Carrying on
    // spends the caller's audits, and the API seeds a member's first site that
    // loaded, so the first competitor would start their dashboard.
    expect(runAudit).toHaveBeenCalledTimes(1);
  });

  it("a competitor whose pages never loaded is listed as skipped, not dropped", async () => {
    // Live since detectUnreachable reads page loads: before, it never fired.
    const runAudit = vi.fn(async ({ domain }: { domain: string }): Promise<AuditResponse> =>
      domain === "dead-rival.com"
        ? { runId: "z", report: unreachableReport(), raw: {} }
        : { runId: "y", report: reportFor(domain), raw: {} },
    );
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com", "dead-rival.com"] },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.skipped).toEqual([{ domain: "dead-rival.com", reason: "unreachable" }]);
  });

  it("an audit whose pages never loaded is not cached: a repeat audits again and still reports it", async () => {
    const runAudit = vi.fn(async ({ domain }: { domain: string }): Promise<AuditResponse> =>
      domain === "dead-rival.com"
        ? { runId: "z", report: unreachableReport(), raw: {} }
        : { runId: "y", report: reportFor(domain), raw: {} },
    );
    const deps = makeDeps({ tier: "pro", client: { runAudit } });
    for (let i = 0; i < 2; i++) {
      const res = await compareCompetitors({ domain: "example.com", competitors: ["dead-rival.com"] }, deps);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.data.skipped).toEqual([{ domain: "dead-rival.com", reason: "unreachable" }]);
    }
    expect(runAudit.mock.calls.filter(([a]) => a.domain === "dead-rival.com")).toHaveLength(2);
  });

  it("ranks the domain against competitors by AI-visibility score (header-less client)", async () => {
    const runAudit = vi.fn(async ({ domain }: { domain: string }): Promise<AuditResponse> => ({
      runId: `run-${domain}`,
      report: reportFor(domain),
      raw: {},
    }));
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.ranking.map((r) => r.domain)).toEqual(["rival.com", "example.com"]);
    expect(res.data.ranking[0]).toMatchObject({ domain: "rival.com", score: 80 });
    // Gaps are APPEARANCE-based, not score-based: rival.com outscores example.com
    // on ChatGPT (90 > 75) but both APPEAR there, so it is not a gap.
    expect(res.data.gaps).toEqual([]);
    // No rate-limit headers -> remaining unknown, but both were audited.
    expect(res.data.quota.audits_used).toBe(2);
    expect(res.data.quota.remaining).toBeNull();
    expect(res.data.skipped).toEqual([]);
  });
});

describe("compare_competitors [Pro] — quota awareness", () => {
  it("enough quota: audits every domain and reports remaining", async () => {
    const client = makeQuotaClient({ start: 10, report: reportFor });
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com", "b.com"] },
      makeDeps({ tier: "pro", client }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.ranking).toHaveLength(3);
    expect(res.data.quota.audits_used).toBe(3);
    expect(res.data.quota.audits_skipped).toBe(0);
    expect(res.data.quota.remaining).toBe(7); // 10 - 3
    expect(res.data.quota.limit).toBe(5);
    expect(res.data.skipped).toEqual([]);
  });

  it("partial quota: ranks what it could audit and clearly reports the skipped rest", async () => {
    // Only 3 audits available: primary + 2 competitors; 3 competitors skipped.
    const client = makeQuotaClient({ start: 3, report: reportFor });
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["c1.com", "c2.com", "c3.com", "c4.com", "c5.com"] },
      makeDeps({ tier: "pro", client }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // primary + 2 competitors ranked; scores are real numbers, never fabricated for skips.
    expect(res.data.ranking).toHaveLength(3);
    for (const r of res.data.ranking) expect(typeof r.score).toBe("number");

    // 3 competitors skipped, all for quota, none silently dropped.
    const quotaSkips = res.data.skipped.filter((s) => s.reason === "quota");
    expect(quotaSkips.map((s) => s.domain).sort()).toEqual(["c3.com", "c4.com", "c5.com"]);
    expect(res.data.quota.audits_used).toBe(3);
    expect(res.data.quota.audits_skipped).toBe(3);
    expect(res.data.quota.remaining).toBe(0);

    // Skipped domains must not appear in the ranking at all.
    const ranked = new Set(res.data.ranking.map((r) => r.domain));
    for (const s of quotaSkips) expect(ranked.has(s.domain)).toBe(false);

    // Summary tells the agent what happened and how many remain.
    expect(res.data.summary).toMatch(/skipped/i);
    expect(res.data.summary).toMatch(/quota/i);
  });

  it("zero quota (primary audit 429s) -> actionable OVER_QUOTA error", async () => {
    const client = makeQuotaClient({ start: 0, report: reportFor });
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      makeDeps({ tier: "pro", client }),
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("OVER_QUOTA");
    // INVERTED deliberately. This used to assert an upgrade_url, which sold the
    // caller the plan they already hold — only a subscriber can reach the daily
    // cap. See tests/quotaIsNotAnUpsell.test.ts for the full reasoning.
    expect(res.error.upgrade_url).toBeUndefined();
    expect(res.error.message).toMatch(/quota|remain|reset/i);
  });

  it("zero quota known up-front (subscription endpoint) -> OVER_QUOTA without spending an audit", async () => {
    const client = makeQuotaClient({ start: 0, preflight: true, report: reportFor });
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      makeDeps({ tier: "pro", client }),
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("OVER_QUOTA");
    // Pre-flight told us there was nothing to spend, so no audit was attempted.
    expect(client.runAudit).not.toHaveBeenCalled();
  });
});

describe("compare_competitors [Pro] — cache reuse & dedup", () => {
  it("dedupes the primary domain and duplicate competitors before spending quota", async () => {
    const client = makeQuotaClient({ start: 10, report: reportFor });
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com", "rival.com", "example.com"] },
      makeDeps({ tier: "pro", client }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Only example.com + rival.com are distinct → 2 audits, not 4.
    expect(client.runAudit).toHaveBeenCalledTimes(2);
    expect(res.data.ranking.map((r) => r.domain).sort()).toEqual(["example.com", "rival.com"]);
  });

  it("reuses a recent cached audit across calls instead of re-spending quota", async () => {
    const client = makeQuotaClient({ start: 10, report: reportFor });
    const cache = new InMemoryAuditCache({ ttlMs: 10 * 60 * 1000 });
    const deps = makeDeps({ tier: "pro", client, cache });

    const first = await compareCompetitors({ domain: "example.com", competitors: ["rival.com"] }, deps);
    expect(first.ok).toBe(true);
    expect(client.runAudit).toHaveBeenCalledTimes(2);

    const second = await compareCompetitors({ domain: "example.com", competitors: ["rival.com"] }, deps);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    // No new audits — both domains served from cache.
    expect(client.runAudit).toHaveBeenCalledTimes(2);
    expect(second.data.quota.audits_used).toBe(0);
    expect(second.data.quota.cached_reused).toBe(2);
    // Ranking is still correct from cached data.
    expect(second.data.ranking.map((r) => r.domain)).toEqual(["rival.com", "example.com"]);
  });

  it("still serves a cached competitor for free even after quota is exhausted mid-fan-out", async () => {
    // c2.com is already cached; only 1 audit remains. The primary spends it, an
    // uncached competitor (c1.com) exhausts the budget — but the cached c2.com
    // must still be ranked (zero cost), not dropped as a quota skip.
    const cache = new InMemoryAuditCache({ ttlMs: 10 * 60 * 1000 });
    cache.set("c2.com", toAiVisibility(reportFor("c2.com")));
    const client = makeQuotaClient({ start: 1, report: reportFor });
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["c1.com", "c2.com"] },
      makeDeps({ tier: "pro", client, cache }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const ranked = res.data.ranking.map((r) => r.domain);
    expect(ranked).toContain("c2.com"); // cached competitor served for free
    expect(ranked).toContain("example.com");
    expect(res.data.quota.audits_used).toBe(1); // only the primary
    expect(res.data.quota.cached_reused).toBe(1);
    // Only the genuinely-uncached competitor is a quota skip.
    expect(res.data.skipped.filter((s) => s.reason === "quota").map((s) => s.domain)).toEqual(["c1.com"]);
  });
});

describe("compare_competitors [Pro] — appearance-based gaps", () => {
  type Presence = { chatgpt: boolean; perplexity: boolean; claude: boolean; gemini: boolean };

  // Builds a report where each engine's per-query client_appears (and the
  // appearances count) is set explicitly, so gap logic can be tested precisely.
  function reportWithPresence(domain: string, p: Presence): AuditReport {
    const report = reachableReport({ base_url: `https://${domain}` });
    const ps = report.ai_visibility.platform_scores!;
    const apply = (key: "ChatGPT" | "Perplexity" | "Claude" | "Gemini", appears: boolean) => {
      const s = ps[key]!;
      s.appearances = appears ? 3 : 0;
      s.results = [
        {
          platform: key,
          query: "best tech company in Seattle, WA",
          recommended: appears ? [domain, "Rival Co"] : ["Rival Co"],
          client_appears: appears,
          position: appears ? 1 : 0,
          competitors: ["Rival Co"],
          is_simulated: false,
        },
      ];
    };
    apply("ChatGPT", p.chatgpt);
    apply("Perplexity", p.perplexity);
    apply("Claude", p.claude);
    apply("Gemini", p.gemini);
    return report;
  }

  function presenceDeps(map: Record<string, Presence>) {
    const runAudit = vi.fn(async ({ domain }: { domain: string }): Promise<AuditResponse> => ({
      runId: `run-${domain}`,
      report: reportWithPresence(domain, map[domain]!),
      raw: {},
    }));
    return makeDeps({ tier: "pro", client: { runAudit } });
  }

  it("flags a gap on an engine where the competitor appears and the site does not", async () => {
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      presenceDeps({
        "example.com": { chatgpt: false, perplexity: true, claude: true, gemini: true },
        "rival.com": { chatgpt: true, perplexity: true, claude: true, gemini: true },
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.gaps).toEqual([{ engine: "chatgpt", competitor: "rival.com" }]);
  });

  it("no gap when both the site and the competitor appear on an engine", async () => {
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      presenceDeps({
        "example.com": { chatgpt: true, perplexity: true, claude: true, gemini: true },
        "rival.com": { chatgpt: true, perplexity: true, claude: true, gemini: true },
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.gaps).toEqual([]);
  });

  it("no gap when neither the site nor the competitor appears on an engine", async () => {
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      presenceDeps({
        "example.com": { chatgpt: false, perplexity: true, claude: true, gemini: true },
        "rival.com": { chatgpt: false, perplexity: true, claude: true, gemini: true },
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.gaps).toEqual([]);
  });

  it("mixed engines: lists only the engines missing for the site where the competitor appears", async () => {
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      presenceDeps({
        // site absent on chatgpt + perplexity; competitor present on chatgpt only.
        "example.com": { chatgpt: false, perplexity: false, claude: true, gemini: true },
        "rival.com": { chatgpt: true, perplexity: false, claude: true, gemini: true },
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // perplexity: competitor also absent -> no gap. claude/gemini: both present -> no gap.
    expect(res.data.gaps).toEqual([{ engine: "chatgpt", competitor: "rival.com" }]);
  });

  it("attributes gaps to the right competitor across multiple competitors", async () => {
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com", "other.com"] },
      presenceDeps({
        "example.com": { chatgpt: false, perplexity: false, claude: true, gemini: true },
        "rival.com": { chatgpt: true, perplexity: false, claude: true, gemini: true }, // gap: chatgpt
        "other.com": { chatgpt: false, perplexity: true, claude: true, gemini: true }, // gap: perplexity
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.gaps).toContainEqual({ engine: "chatgpt", competitor: "rival.com" });
    expect(res.data.gaps).toContainEqual({ engine: "perplexity", competitor: "other.com" });
    expect(res.data.gaps).toHaveLength(2);
  });
});

describe("compare_competitors — the market scope is the question's, not each domain's", () => {
  const ok = (domain: string): AuditResponse =>
    ({ runId: `run-${domain}`, report: reportFor(domain), raw: {} });

  it("applies one business_location to the primary AND every competitor", async () => {
    // Deliberate: a comparison asks about one market — "who does ChatGPT
    // recommend for a trauma retreat in Chiang Mai" — so the place belongs to
    // the question. Scoring competitors globally while scoring the caller
    // locally would compare two different questions and call it a ranking.
    const runAudit = vi.fn(async ({ domain }: { domain: string }) => ok(domain));
    const res = await compareCompetitors(
      {
        domain: "example.com",
        competitors: ["rival.com", "other.com"],
        business_location: "Chiang Mai, Thailand",
      },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    expect(res.ok).toBe(true);
    expect(runAudit).toHaveBeenCalledTimes(3);
    for (const call of runAudit.mock.calls) {
      expect(call[0].businessCity).toBe("Chiang Mai, Thailand");
    }
  });

  it("sends no city when none was given, so detection is unchanged", async () => {
    const runAudit = vi.fn(async ({ domain }: { domain: string }) => ok(domain));
    await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    expect(runAudit).toHaveBeenCalledTimes(2);
    for (const call of runAudit.mock.calls) {
      expect(call[0].businessCity).toBeUndefined();
    }
  });

  it("does NOT forward a business_name — that would score rivals as the caller", async () => {
    // SUPPLIED, or this asserts nothing. The first version of this test never
    // put a business_name in the args, so it passed against an implementation
    // that forwarded one — the mutation that added `businessName: "Acme"` to
    // the runAudit call was caught by the source change, not by this test.
    const runAudit = vi.fn(async ({ domain }: { domain: string }) => ok(domain));
    await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"],
        business_location: "Hilo, HI",
        business_name: "Acme Roofing" } as never,
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    expect(runAudit).toHaveBeenCalledTimes(2);
    for (const call of runAudit.mock.calls) {
      expect(call[0].businessName).toBeUndefined();
    }
  });

  it("names the market it used, so a scoped comparison is not mistaken for a global one", async () => {
    const runAudit = vi.fn(async ({ domain }: { domain: string }) => ok(domain));
    const scoped = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"],
        business_location: "  Chiang Mai, Thailand  " },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    expect(scoped.ok).toBe(true);
    if (!scoped.ok) return;
    // Trimmed once at the entry, so the value named here is the value sent
    // AND the value in the cache key — they disagreed before, and the second
    // spelling re-spent the hard 10/day quota to learn what the first knew.
    expect(scoped.data.market).toBe("Chiang Mai, Thailand");

    const global = await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] },
      makeDeps({ tier: "pro", client: { runAudit: vi.fn(async ({ domain }: { domain: string }) => ok(domain)) } }),
    );
    expect(global.ok).toBe(true);
    if (!global.ok) return;
    expect(global.data.market).toBeNull();
  });

  it("caches per location, so two scopes are two measurements", async () => {
    // The cache is keyed by host alone until you add a location to the
    // question. A domain scored against Chiang Mai and against nothing are
    // different measurements with different competitors, and a host-only key
    // would serve whichever landed first for the next 24 hours.
    const cache = new InMemoryAuditCache({ ttlMs: 60_000 });
    const runAudit = vi.fn(async ({ domain }: { domain: string }) => ok(domain));
    const deps = makeDeps({ tier: "pro", client: { runAudit }, cache });

    await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"] }, deps);
    const afterGlobal = runAudit.mock.calls.length;

    await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"],
        business_location: "Chiang Mai, Thailand" }, deps);
    expect(runAudit.mock.calls.length).toBe(afterGlobal * 2);

    // ...and the SAME scope still reuses, so the quota saving survives.
    await compareCompetitors(
      { domain: "example.com", competitors: ["rival.com"],
        business_location: "Chiang Mai, Thailand" }, deps);
    expect(runAudit.mock.calls.length).toBe(afterGlobal * 2);
  });
});

describe("compare_competitors — fits inside one tool call", () => {
  // Claude stops waiting for a tool after 240s and a cold audit takes ~70s, so
  // the competitors cannot be audited one after another. These drive a fake
  // clock: every audit "takes" the time its test gives it.
  afterEach(() => {
    vi.useRealTimers();
  });

  const REQUEST_TIMEOUT_MS = 120_000; // testConfig's, and production's default
  const LATEST_START_MS = TOOL_CALL_BUDGET_MS - AFTER_AUDIT_MS - REQUEST_TIMEOUT_MS;

  /** runAudit where each domain's audit takes `ms(domain)` of fake time. */
  function timedAudit(ms: (domain: string) => number) {
    return vi.fn(async ({ domain }: { domain: string }): Promise<AuditResponse> => {
      await new Promise((r) => setTimeout(r, ms(domain)));
      return { runId: `run-${domain}`, report: reportFor(domain), raw: {} };
    });
  }

  /** Runs the comparison on the fake clock; returns the result and when it answered. */
  async function runTimed(args: Parameters<typeof compareCompetitors>[0], deps: ReturnType<typeof makeDeps>) {
    vi.useFakeTimers();
    const t0 = Date.now();
    let answeredAt: number | null = null;
    const pending = compareCompetitors(args, deps).then((r) => {
      answeredAt = Date.now() - t0;
      return r;
    });
    await vi.advanceTimersByTimeAsync(TOOL_CALL_BUDGET_MS + 60_000);
    const res = await pending;
    return { res, answeredAt: answeredAt as number | null };
  }

  it("audits the competitors at the same time: three cold ones answer in two audits' time", async () => {
    const runAudit = timedAudit(() => 70_000);
    const { res, answeredAt } = await runTimed(
      { domain: "example.com", competitors: ["c1.com", "c2.com", "c3.com"] },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.ranking).toHaveLength(4);
    expect(res.data.skipped).toEqual([]);
    // One after another this was 4 x 70s = 280s, past the 240s limit.
    expect(answeredAt).toBe(140_000);
  });

  it("starts no competitor audit that could outlive the call, and says so", async () => {
    // The primary answers 1ms after the last moment a 120s audit could start
    // and still finish inside the budget.
    const cache = new InMemoryAuditCache({ ttlMs: 60_000 });
    cache.set("cached.com", toAiVisibility(reportFor("cached.com")));
    const runAudit = timedAudit((d) => (d === "example.com" ? LATEST_START_MS + 1 : 70_000));
    const { res, answeredAt } = await runTimed(
      { domain: "example.com", competitors: ["c1.com", "cached.com", "c2.com"] },
      makeDeps({ tier: "pro", client: { runAudit }, cache }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Only the primary was sent: nothing was left running past the answer.
    expect(runAudit).toHaveBeenCalledTimes(1);
    expect(answeredAt).toBe(LATEST_START_MS + 1);

    // The cached competitor is free and instant, so it is still compared.
    expect(res.data.ranking.map((r) => r.domain).sort()).toEqual(["cached.com", "example.com"]);
    expect(res.data.skipped.map((s) => [s.domain, s.reason])).toEqual([
      ["c1.com", "time_limit"],
      ["c2.com", "time_limit"],
    ]);
    // Not a quota skip: the budget was not what stopped them, and nothing was spent.
    expect(res.data.quota.audits_used).toBe(1);
    expect(res.data.quota.audits_skipped).toBe(0);
    expect(res.data.summary).toMatch(/2 competitors were not audited/);
    expect(res.data.summary).toMatch(/time limit/);
    expect(res.data.summary).toMatch(/No quota was spent/);
    expect(res.data.summary).not.toMatch(/could not be audited/);
  });

  it("still starts them when the primary answers exactly at the last moment, and answers inside the limit", async () => {
    // The other side of the boundary. Each competitor runs to the request
    // timeout, the slowest a started audit can be.
    const runAudit = timedAudit((d) => (d === "example.com" ? LATEST_START_MS : REQUEST_TIMEOUT_MS));
    const { res, answeredAt } = await runTimed(
      { domain: "example.com", competitors: ["c1.com", "c2.com"] },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(runAudit).toHaveBeenCalledTimes(3);
    expect(res.data.skipped).toEqual([]);
    expect(answeredAt).toBe(TOOL_CALL_BUDGET_MS - AFTER_AUDIT_MS);
    expect(answeredAt!).toBeLessThan(240_000);
  });

  it("an exhausted budget is reported as quota, not time, when both apply", async () => {
    // Waiting for the reset is the remedy; a re-run now would be refused again.
    vi.useFakeTimers();
    const client = makeQuotaClient({ start: 1, report: reportFor });
    const slow = client.runAudit as ReturnType<typeof vi.fn>;
    const inner = slow.getMockImplementation()!;
    slow.mockImplementation(async (a: { domain: string }) => {
      await new Promise((r) => setTimeout(r, LATEST_START_MS + 1));
      return inner(a);
    });
    const pending = compareCompetitors(
      { domain: "example.com", competitors: ["c1.com"] },
      makeDeps({ tier: "pro", client }),
    );
    await vi.advanceTimersByTimeAsync(TOOL_CALL_BUDGET_MS);
    const res = await pending;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.skipped).toEqual([{ domain: "c1.com", reason: "quota" }]);
  });
});

describe("compare_competitors — quota stays exact when audits run at once", () => {
  it("sends no audit the known budget cannot cover", async () => {
    // 3 left: the primary's header says 2 remain, so exactly two competitors
    // are sent. Sending all five would end the same way on paper — the API
    // answers the rest 429 and charges nothing — so the test counts the calls.
    const client = makeQuotaClient({ start: 3, report: reportFor });
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["c1.com", "c2.com", "c3.com", "c4.com", "c5.com"] },
      makeDeps({ tier: "pro", client }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(client.runAudit).toHaveBeenCalledTimes(3);
    // The list's order decides who gets the budget, as it did sequentially.
    expect(res.data.ranking.map((r) => r.domain).sort()).toEqual(["c1.com", "c2.com", "example.com"]);
    expect(res.data.skipped.map((s) => s.domain)).toEqual(["c3.com", "c4.com", "c5.com"]);
    expect(res.data.quota.remaining).toBe(0);
  });

  it("with no budget known, sends every competitor and spends only what the API accepts", async () => {
    // The primary comes from the cache, so no header says what is left. All
    // five are sent; the API reserves two and answers the rest 429, which
    // costs nothing. Spend and the report match the sequential loop's.
    const cache = new InMemoryAuditCache({ ttlMs: 60_000 });
    cache.set("example.com", toAiVisibility(reportFor("example.com")));
    const client = makeQuotaClient({ start: 2, report: reportFor });
    const res = await compareCompetitors(
      { domain: "example.com", competitors: ["c1.com", "c2.com", "c3.com", "c4.com", "c5.com"] },
      makeDeps({ tier: "pro", client, cache }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(client.runAudit).toHaveBeenCalledTimes(5);
    expect(res.data.quota.audits_used).toBe(2);
    expect(res.data.quota.audits_skipped).toBe(3);
    expect(res.data.quota.cached_reused).toBe(1);
    expect(res.data.quota.remaining).toBe(0);
    expect(res.data.ranking).toHaveLength(3);
    expect(res.data.skipped.every((s) => s.reason === "quota")).toBe(true);
  });

  it("compares counts within one day only, when UTC midnight falls mid-fan-out", async () => {
    // c2 was reserved before midnight (yesterday's last slot), c1 after it.
    // c1 answers first. Yesterday's 0 arriving later must not replace
    // today's 9, and the reset reported is today's.
    const D1 = "2026-10-15T23:59:59.999Z";
    const D2 = "2026-10-16T23:59:59.999Z";
    const headers: Record<string, RateLimit> = {
      "example.com": { limit: 10, remaining: 2, reset: D1 },
      "c1.com": { limit: 10, remaining: 9, reset: D2 },
      "c2.com": { limit: 10, remaining: 0, reset: D1 },
    };
    const release: Record<string, () => void> = {};
    const runAudit = vi.fn(async ({ domain }: { domain: string }): Promise<AuditResponse> => {
      if (domain !== "example.com") await new Promise<void>((r) => { release[domain] = r; });
      return { runId: `run-${domain}`, report: reportFor(domain), rateLimit: headers[domain]!, raw: {} };
    });
    const pending = compareCompetitors(
      { domain: "example.com", competitors: ["c1.com", "c2.com"] },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    await vi.waitFor(() => expect(Object.keys(release)).toHaveLength(2));
    release["c1.com"]!();
    await new Promise((r) => setTimeout(r, 0));
    release["c2.com"]!();
    const res = await pending;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.quota.remaining).toBe(9);
    expect(res.data.quota.reset).toBe(D2);
  });

  it("reports the lowest remaining seen, whatever order the answers arrive in", async () => {
    // Like the API: each request is reserved as it arrives and its header is
    // the count at that moment. The competitors answer in REVERSE order, so
    // the last answer to land carries the oldest (highest) count.
    let remaining = 10;
    const release: Array<() => void> = [];
    const runAudit = vi.fn(async ({ domain }: { domain: string }): Promise<AuditResponse> => {
      remaining -= 1;
      const rateLimit: RateLimit = { limit: 10, remaining, reset: "2026-10-15T23:59:59.999Z" };
      if (domain !== "example.com") await new Promise<void>((r) => release.push(r));
      return { runId: `run-${domain}`, report: reportFor(domain), rateLimit, raw: {} };
    });
    const pending = compareCompetitors(
      { domain: "example.com", competitors: ["c1.com", "c2.com", "c3.com"] },
      makeDeps({ tier: "pro", client: { runAudit } }),
    );
    await vi.waitFor(() => expect(release).toHaveLength(3));
    for (const r of [...release].reverse()) {
      r();
      await Promise.resolve();
    }
    const res = await pending;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.quota.audits_used).toBe(4);
    expect(res.data.quota.remaining).toBe(6);
    expect(res.data.summary).toMatch(/6 audits remain today/);
  });
});
