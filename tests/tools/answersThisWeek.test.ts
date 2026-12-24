/**
 * `answers_this_week`: get_monitoring_status and get_changes name who the assistants named instead, for which question,
 * and the first open step, where they used to give a paying member a score alone.
 */
import { describe, it, expect, vi } from "vitest";
import { getMonitoringStatus } from "../../src/tools/getMonitoringStatus.js";
import { getChanges } from "../../src/tools/getChanges.js";
import { answersThisWeekShape, readAnswers, sayAnswers, type AnswersThisWeek } from "../../src/tools/answersThisWeek.js";
import { WaApiClient } from "../../src/api/client.js";
import { WaApiError } from "../../src/api/errors.js";
import type { WeeklyAnswersSite } from "../../src/api/types.js";
import { makeDeps, testConfig } from "../helpers.js";

const WEEK: AnswersThisWeek = {
  week: "2026-12-21", complete: true, answers: 12, named: 1,
  before: { week: "2026-12-14", answers: 10, named_before: 0, named_after: 1 },
  rivals: [{ name: "Beta Co", answers: 9 }, { name: "Gamma", answers: 4 }, { name: "Delta", answers: 1 }, { name: "Epsilon", answers: 1 }],
  rivals_checked: 5,
  questions: [
    { text: "best widget shop", answers: 6, named: 1, rivals: [{ name: "Beta Co", answers: 4 }] },
    { text: "widget repair near me", answers: 6, named: 0, rivals: [{ name: "Beta Co", answers: 5 }, { name: "Gamma", answers: 4 }] },
  ],
  changes: [{ type: "competitor_appeared", title: "ChatGPT now names Beta Co", detail: "You are not named." }],
  next_step: { kind: "listing", name: "G2", title: "Get listed on G2", answers: 7, url: "https://www.g2.com/" },
  next_check: "2026-12-28",
};
const row = (domain = "acme.com", over: Record<string, unknown> = {}): WeeklyAnswersSite =>
  ({ domain, week: { state: "ready", ...WEEK, ...over } });
const SITE = {
  domain: "acme.com", cadence: "weekly", active: true, last_audited_at: null, next_run_at: null, snapshots_count: 1,
  latest: { score: 8, by_engine: { chatgpt: 8, perplexity: 8, claude: 8, gemini: 8 }, captured_at: "2026-12-21T09:00:00Z", is_simulated: false },
  previous: null,
};
const status = vi.fn(async () => ({ limit: 5, used: 2, remaining: 3, sites: [SITE, { ...SITE, domain: "other.com" }] }));
const CHANGES = {
  score_delta: 3, engine_changes: [], competitor_changes: [], new_issues: [], resolved_issues: [], summary: "Up 3 since 2026-12-14.",
};
const client = (rows: WeeklyAnswersSite[], more = 0) => ({
  getMonitoringStatus: status as never, getChanges: vi.fn(async () => CHANGES), getWeeklyAnswers: vi.fn(async () => ({ sites: rows, more })),
});

describe("answers_this_week", () => {
  it("get_monitoring_status names the competitors, the question and the next step on the site they are of", async () => {
    const res = await getMonitoringStatus({}, makeDeps({ tier: "pro", client: client([row()]) }));
    if (!res.ok) throw new Error(res.error.message);
    const [acme, other] = res.data.sites;
    expect(acme!.answers_this_week).toEqual(WEEK);
    expect(acme!.summary).toBe(
      "acme.com: AI visibility 8/100 (baseline; no change yet). "
      + "In the week of 2026-12-21, assistants named the site in 1 of 12 answers to its tracked questions (of the 10 answers both checks have, 0 in the week of 2026-12-14 and 1 now). "
      + "Competitors on its list they named most: Beta Co (9 answers), Gamma (4) and Delta (1). "
      + 'For "widget repair near me", Beta Co was named in 5 of 6 answers and the site in none. '
      + 'For "best widget shop", Beta Co was named in 4 of 6 answers and the site in 1. '
      + "New since the check before: ChatGPT now names Beta Co. "
      + "First open step on its dashboard: Get listed on G2, which assistants cited in 7 answers over the last 12 weeks.");
    expect(other).not.toHaveProperty("answers_this_week");
    expect(other!.summary).toBe("other.com: AI visibility 8/100 (baseline; no change yet).");
  });

  it("get_changes asks for the one site and adds it to the change", async () => {
    const c = client([row()]);
    const res = await getChanges({ domain: "https://www.Acme.com/pricing" }, makeDeps({ tier: "pro", client: c }));
    if (!res.ok) throw new Error(res.error.message);
    expect(c.getWeeklyAnswers).toHaveBeenCalledWith(expect.objectContaining({ domain: "https://www.Acme.com/pricing" }));
    expect(res.data.score_delta).toBe(3);
    expect(res.data.answers_this_week).toEqual(WEEK);
    expect(res.data.summary).toMatch(/^Up 3 since 2026-12-14\. In the week of 2026-12-21, assistants named the site in 1 of 12 /);
  });

  it("leaves both replies as they were when the week cannot be read", async () => {
    const failing = { ...client([]), getWeeklyAnswers: vi.fn(async () => { throw new WaApiError("NOT_FOUND" as never, "no such route"); }) };
    for (const c of [failing, client([]), client([{ domain: "acme.com", week: null }]), client([row("acme.com", { state: "first_week" })]),
      client([row("acme.com", { answers: "12" })]), client([{ domain: 7, week: WEEK } as never, row("  ")])] as const) {
      const res = await getChanges({ domain: "acme.com" }, makeDeps({ tier: "pro", client: c }));
      if (!res.ok) throw new Error(res.error.message);
      expect(res.data).toEqual(CHANGES);
      const all = await getMonitoringStatus({}, makeDeps({ tier: "pro", client: c }));
      if (!all.ok) throw new Error(all.error.message);
      expect(all.data.sites[0]).not.toHaveProperty("answers_this_week");
    }
  });

  it("keeps every site when one has a host the domain check refuses", async () => {
    const odd = ["example.xn--p1ai", "a_b.com"];
    const c = { ...client([row(odd[0]), row(odd[1]), row()]),
      getMonitoringStatus: vi.fn(async () => ({ limit: 5, used: 3, remaining: 2, sites: [...odd, "acme.com"].map((domain) => ({ ...SITE, domain })) })) as never };
    const res = await getMonitoringStatus({}, makeDeps({ tier: "pro", client: c }));
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.sites.map((s) => s.answers_this_week?.named)).toEqual([1, 1, 1]);
    // However it is written: the API matched it and sent that site's row alone.
    for (const domain of [odd[0]!, "пример.рф", "https://a_b.com/"]) {
      const one = await getChanges({ domain }, makeDeps({ tier: "pro", client: client([row(odd[0])]) }));
      expect(one.ok && one.data.answers_this_week?.named, domain).toBe(1);
    }
  });

  it("says how many sites it did not read", async () => {
    const many = { ...client([row()], 3), getMonitoringStatus: vi.fn(async () => ({ limit: 20, used: 13, remaining: 7, sites: [SITE] })) as never };
    const res = await getMonitoringStatus({}, makeDeps({ tier: "pro", client: many }));
    expect(res.ok && res.data.summary).toContain("is read for the 10 newest sites; the member's dashboard has the other 3.");
  });

  it("get_changes with nothing to compare yet still says who was named, and any other failure is as it was", async () => {
    const refuse = (code: string) => ({ ...client([row()]), getChanges: vi.fn(async () => { throw new WaApiError(code as never, "Only one snapshot so far."); }) });
    const early = await getChanges({ domain: "acme.com" }, makeDeps({ tier: "pro", client: refuse("NOT_YET_AVAILABLE") }));
    expect(!early.ok && early.error.message).toMatch(/^Only one snapshot so far\. In the week of 2026-12-21, assistants named the site in 1 of 12 /);
    const down = await getChanges({ domain: "acme.com" }, makeDeps({ tier: "pro", client: refuse("UPSTREAM_ERROR") }));
    expect(!down.ok && down.error.message).toBe("Only one snapshot so far.");
  });

  it("is not asked for without Pro", async () => {
    const c = client([row()]);
    expect((await getMonitoringStatus({}, makeDeps({ tier: "free", client: c }))).ok).toBe(false);
    expect((await getChanges({ domain: "acme.com" }, makeDeps({ tier: "free", client: c }))).ok).toBe(false);
    expect(c.getWeeklyAnswers).not.toHaveBeenCalled();
  });

  it("says a check still running, a name not known, nobody named and nothing left to do as they are", () => {
    expect(sayAnswers({ ...WEEK, complete: false, before: null })).toMatch(/^So far in the week of 2026-12-21, with the check still running, assistants named the site in 1 of 12 /);
    expect(sayAnswers({ ...WEEK, before: { ...WEEK.before!, answers: 12 } })).toContain("in 1 of 12 answers to its tracked questions (0 in the week of 2026-12-14).");
    const unknown = sayAnswers({ ...WEEK, named: null, before: null, questions: WEEK.questions.map((q) => ({ ...q, named: null })) });
    expect(unknown).toContain("whether they named the site is not known yet");
    expect(unknown).not.toMatch(/site in none|named the site in/);
    const alone = sayAnswers({ ...WEEK, rivals: [], questions: [], next_step: null });
    expect(alone).toContain("They named none of the 5 competitors on its list that this check looked for.");
    expect(alone).not.toContain("open step");
    expect(sayAnswers({ ...WEEK, rivals: [], rivals_checked: 0, questions: [], next_step: null })).not.toMatch(/competitor/i);
    // A question the site leads is not one it lost.
    expect(sayAnswers({ ...WEEK, questions: [{ text: "q", answers: 6, named: 4, rivals: [{ name: "Beta Co", answers: 4 }] }] })).not.toContain('"q"');
  });

  it("uses no price, plan or offer, so it reads the same in every client", () => {
    expect(sayAnswers(WEEK)).not.toMatch(/\$|price|plan|trial|upgrade|subscri|\bpro\b/i);
  });

  it("the client asks the one route, with the domain when there is one, and takes no other shape for rows", async () => {
    const asked: string[] = [];
    const answer = (body: unknown) => new WaApiClient(testConfig(), {
      fetch: (async (url: unknown) => { asked.push(String(url)); return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }); }) as typeof fetch,
    });
    expect(await answer({ success: true, sites: [row()], more: 2 }).getWeeklyAnswers({ domain: "acme.com" })).toEqual({ sites: [row()], more: 2 });
    expect(await answer({ success: true }).getWeeklyAnswers()).toEqual({ sites: [], more: 0 });
    expect(asked).toEqual(["https://api.website-auditor.io/api/weekly-answers?domain=acme.com", "https://api.website-auditor.io/api/weekly-answers"]);
    expect(answersThisWeekShape.safeParse(WEEK).success).toBe(true);
    expect((await readAnswers(makeDeps({ client: client([row("www.acme.com")]) }))).of("acme.com")).toEqual(WEEK);
  });
});
