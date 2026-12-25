/**
 * The declared output schemas, checked against what the tools actually return.
 *
 * These run through the REAL server over the in-memory transport rather than
 * calling handlers directly, because the thing under test is not the shape of
 * an object — it is the SDK's `validateToolOutput`, which parses every
 * successful `structuredContent` against the declared schema and throws
 * `McpError` when it does not match. A schema tightened past what a real
 * response carries does not report a problem there; it MANUFACTURES one, and
 * the tool that worked yesterday returns an error today. Only the real path
 * catches that.
 *
 * The fake client returns realistic payloads (populated lists, a nested
 * `change` block, a tri-state `sources` field) rather than the empty defaults,
 * because an empty array satisfies any element schema and would make this file
 * pass while proving nothing about the nested shapes.
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../../src/mcp/server.js";
import { SERVED_TOOLS } from "../../src/tools/registry.js";
import { OUTPUT_SCHEMAS } from "../../src/tools/outputSchemas.js";
import { makeDeps, errorPayload } from "../helpers.js";
import { reachableReport } from "../fixtures/reports.js";
import { PRICE } from "../../src/tools/upgrade.js";
import { WaApiError } from "../../src/api/errors.js";

/** The run richClient's runAudit returns, so the snapshot get_ai_visibility's trend ends at. */
const AUDITED_RUN = "abc123def456";

const FIX_REQUEST = {
  id: "0b6c1f5e-8a4d-4c39-9f1e-2a7d3c5b9e10", kind: "business_facts", path: "mcp", platform: "wordpress",
  status: null, presses: 1, requested_at: "2026-11-03T10:00:00Z", last_pressed_at: "2026-11-03T10:00:00Z",
  applied_at: null, checked_at: null, verified_at: null, check: null,
};
const FIX_REQUEST_CHECKED = {
  ...FIX_REQUEST, kind: "llms_txt", status: "live", applied_at: "2026-11-03T10:05:00Z", checked_at: "2026-11-03T10:05:00Z",
  verified_at: "2026-11-03T10:05:00Z", check: { live: true, reached: true, missing: [], checked_at: "2026-11-03T10:05:00Z" },
};
const CONFIRM_BLOCK = {
  kind: "premises",
  facts: [
    { fact: "name", label: "Business name", noun: "business name", site: null, source: "audit", confirmed: null },
    { fact: "city", label: "City", noun: "city", site: "Hilo, HI", source: "site_markup", confirmed: "Hilo, HI", stale: true, was: "Hilo" },
  ],
  confirmed_at: null,
  stale: ["city"],
  draftable: ["name", "city"],
  drafts: null,
  can_confirm: true,
};
const SEEN = { kind: "premises", facts: { city: "Hilo, HI", phone: null } };
const SERVED_FIX = {
  kind: "business_facts",
  title: "Your business facts, ready to paste",
  facts: { name: "Example Bakery", city: "Hilo, HI" },
  blocks: [
    { id: "structured_data", label: "Structured data", format: "html", content: "<script type=\"application/ld+json\">{}</script>" },
    { id: "llms_txt", label: "llms.txt", format: "text", filename: "llms.txt", content: "# Example" },
  ],
  advice: "Keep one copy of this markup.",
  checks: ["Your home page's structured data names your business and states your city, as you confirmed them."],
  steps: {
    platform: "developer_host", label: "Deployed from code", steps: ["Hand the prompt to your coding agent."], note: null,
    agent_prompt: "Add this structured data to the home page.", picker: [{ key: "wordpress", label: "WordPress" }], can_apply: true,
  },
  copy_all: "Add this structured data to the home page.\n\nStructured data:\n<script></script>",
};

/**
 * Overrides for the endpoints whose defaults are empty or throw.
 *
 * Empty is the enemy here: `list_tracked_sites` defaulting to `tracked: []`
 * would validate against a schema describing entirely the wrong element, so
 * every list gets at least one row.
 *
 * Not every nullable field is sent both ways. Of those in the
 * get_ai_visibility and get_monitoring_status schemas, the payloads this file
 * validates carry both null and a value only in get_ai_visibility's `trend`,
 * `trend.change_7d`, `trend.change_30d` and `sources[].url`, and in
 * get_monitoring_status's `sites[].latest_score` and `sites[].change`. Every
 * other one carries only a value: the four `by_engine` scores, the four
 * `appears_by_engine` flags, `top_competitor` and `sources`, and
 * `sites[].last_audited_at` and `sites[].next_run_at`, which sparseClient's
 * minimal payload leaves out rather than sending as null.
 */
const richClient = {
  // What GET /api/weekly-answers sends for a site: answers_this_week on get_changes and get_monitoring_status.
  getWeeklyAnswers: async () => ({ more: 0, sites: [{
    domain: "example.com",
    week: {
      state: "ready", week: "2026-08-17", complete: true, answers: 12, named: 2,
      before: { week: "2026-08-10", answers: 12, named_before: 3, named_after: 2 },
      rivals: [{ name: "Beta Co", answers: 9 }], rivals_checked: 4,
      questions: [{ text: "best widget shop", answers: 6, named: null, rivals: [{ name: "Beta Co", answers: 5 }] }],
      changes: [{ type: "target_dropped", title: "Gemini stopped naming you", detail: "You were #3." }],
      next_step: { kind: "article", name: "widgets.example", title: "Get included in the article on widgets.example", answers: 5, url: null },
      next_check: "2026-08-24",
    },
  }] }),
  getChanges: async () => ({
    score_delta: -4,
    engine_changes: [{ engine: "chatgpt", from: 61, to: 57, delta: -4 }],
    // Always empty in every real result (outputSchemas.ts), so never populated here.
    competitor_changes: [],
    new_issues: [],
    resolved_issues: [],
    // Every field a same-question comparison adds beside the delta.
    from_captured_at: "2026-08-13T09:00:00Z",
    to_captured_at: "2026-08-20T09:00:00Z",
    skipped_snapshots: 1,
    note: "Compared with 2026-08-13, the most recent snapshot that asked the same question; passed over in between: 1 snapshot that asked a different question.",
  }),
  // A series whose trend fills both windows, the 30-day one passing over an
  // audit in another market, and carries a question note, so get_ai_visibility's
  // `trend` is validated populated. The trend ends at the snapshot of the run the
  // audit returned, so every row carries its run's id, as the real history does,
  // and the newest is AUDITED_RUN's: without that, the trend is null, and a null
  // is all the schema is shown. The test after the loop below holds this true.
  getAiVisibilityHistory: async () => {
    const asked = {
      key: "q-example", business_name: "Example", name_source: "detected",
      business_location: "", market_scope: "global", queries: ["best example"],
    };
    const elsewhere = { ...asked, key: "q-honolulu", business_location: "Honolulu, HI", queries: ["best example in Honolulu, HI"] };
    const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
    const snapshot = (n: number, run_id: string, score: number, source: string | null, question: typeof asked) =>
      ({ captured_at: daysAgo(n), run_id, score, by_engine: { chatgpt: score }, is_simulated: false, source, question });
    return [
      snapshot(20, "weekly-run-1", 40, "scheduled", asked),
      snapshot(10, "honolulu-audit-run", 90, null, elsewhere),
      snapshot(4, "weekly-run-2", 50, "scheduled", asked),
      snapshot(1, AUDITED_RUN, 57, null, asked),
    ];
  },
  compareCompetitors: async () => ({
    ranking: [
      { domain: "example.com", score: 57 },
      { domain: "rival.com", score: null, note: "Audit failed; not ranked." },
    ],
    gaps: [{ engine: "perplexity", competitor: "rival.com" }],
    quota: {
      limit: 10,
      remaining: 7,
      audits_used: 2,
      audits_skipped: 1,
      cached_reused: 1,
      reset: "2026-08-28T00:00:00Z",
    },
    skipped: [{ domain: "down.example", reason: "unreachable", detail: "DNS failure" }],
    summary: "Compared 2 of 4 domains.",
  }),
  listTrackedDomains: async () => ({
    limit: 5,
    used: 1,
    remaining: 4,
    tracked: [{
      domain: "example.com",
      cadence: "weekly",
      active: true,
      digest_enabled: true,
      last_audited_at: "2026-08-20T00:00:00Z",
      next_run_at: "2026-08-27T00:00:00Z",
      created_at: null,
    }],
  }),
  // A site whose change passed over a snapshot, so get_monitoring_status's
  // `change` span and `note` are validated populated.
  getMonitoringStatus: async () => {
    const asked = {
      key: "q-example", business_name: "Example", name_source: "detected",
      business_location: "", market_scope: "global", queries: ["best example"],
    };
    const snapshot = (score: number, captured_at: string) => ({
      score,
      by_engine: { chatgpt: score, perplexity: null, claude: score, gemini: score },
      captured_at,
      is_simulated: false,
      source: "scheduled",
      question: asked,
    });
    return {
      limit: 5,
      used: 1,
      remaining: 4,
      sites: [{
        domain: "example.com",
        cadence: "weekly",
        active: true,
        last_audited_at: "2026-08-20T00:00:00Z",
        next_run_at: "2026-08-27T00:00:00Z",
        snapshots_count: 3,
        latest: snapshot(57, "2026-08-20T09:00:00Z"),
        previous: snapshot(61, "2026-08-13T09:00:00Z"),
        comparison: { status: "compared", skipped_snapshots: 1 },
      }],
    };
  },
  getRecommendations: async () => ({
    recommendations: [
      { action: "Add FAQ schema", why: "Assistants quote FAQ blocks.", expected_impact: "high", effort: "low" },
    ],
  }),
  generateSchema: async () => ({
    jsonld: { "@context": "https://schema.org", "@type": "LocalBusiness", name: "Your Business Name" },
    placement_notes:
      'Replace "Your Business Name" with the business\'s name as customers know it, confirmed with the owner, ' +
      "then embed this in the <head> of your homepage.",
  }),
  getReport: async () => ({ report_url: "https://website-auditor.io/r/abc", badge_html: "<a href='#'>badge</a>" }),
  getGtmPlan: async () => ({
    plan_markdown: "## Week 1\n- Claim listings",
    plan_sections: [{ title: "Week 1", body_lines: ["Claim listings"] }],
    sources_used: ["https://example.com/about"],
    model: "gpt-5",
    // Nulls, not omissions — the engine builds each card with
    // dict.fromkeys and fills a field only when the plan wrote it. A schema
    // declaring these as plain strings would fail HERE rather than in front
    // of a customer who has already been billed for the plan.
    plan_phases: [
      {
        phase: 30,
        range: "Days 1–30",
        name: "Foundation",
        short: "30 Days",
        headline: "Get listed where the assistants look",
        focus: null,
        actions: [
          {
            title: "Claim the Yelp listing",
            effort: "2 hours",
            priority: "High",
            why: null,
            goal: null,
            steps: ["Open the claim form"],
          },
          // The card the plan wrote as a bare heading: every optional field
          // null, steps empty. This is the ordinary case, not an edge one —
          // parse_plan_actions fills a field only when the plan wrote it —
          // and without a row like this the schema's nullability is never
          // actually exercised here.
          { title: "Add FAQ schema", effort: null, priority: null, why: null, goal: null, steps: [] },
        ],
      },
      {
        phase: 60,
        range: "Days 31–60",
        name: "Authority",
        short: "60 Days",
        headline: null,
        focus: null,
        actions: [],
      },
    ],
  }),
  getSubscription: async () => ({ tier: "pro" as const, status: "active" }),
  runAudit: async () => ({ runId: AUDITED_RUN, report: reachableReport(), raw: {} }),
  // "Get this fix": every list populated, every nullable field sent both ways
  // across the requests below.
  listFixes: async () => ({
    site: { domain: "example.com" },
    platform: "wordpress",
    platforms: [{ key: "wordpress", label: "WordPress" }, { key: "developer_host", label: "Deployed from code" }],
    top: "business_facts",
    fixes: [
      { kind: "business_facts", title: "Your business facts, ready to paste", needed: true, why: "AI assistants get your city wrong.", can_apply: true, request: null },
      { kind: "llms_txt", title: "An llms.txt for your site", needed: false, why: "Your site's llms.txt is in place.", can_apply: true, request: FIX_REQUEST_CHECKED },
    ],
  }),
  getFixFacts: async () => ({ confirm: CONFIRM_BLOCK, seen: SEEN, name: "Example Bakery" }),
  getFix: async () => ({ request: FIX_REQUEST, fix: SERVED_FIX }),
  confirmFacts: async () => ({ confirm: { ...CONFIRM_BLOCK, confirmed_at: "2026-11-03T10:01:00Z" }, seen: SEEN }),
  checkFix: async () => ({
    request: FIX_REQUEST_CHECKED,
    check: { live: false, reached: true, missing: [{ fact: "city", what: "City", detail: "Your structured data doesn't state your city yet." }], checked_at: "2026-11-03T10:05:00Z" },
  }),
};

/** The arguments each tool needs to reach a SUCCESS result. */
const ARGS: Record<string, Record<string, unknown>> = {
  get_ai_visibility: { domain: "example.com" },
  run_audit: { domain: "example.com" },
  get_changes: { domain: "example.com" },
  compare_competitors: { domain: "example.com", competitors: ["rival.com"] },
  track_site: { domain: "example.com" },
  untrack_site: { domain: "example.com" },
  list_tracked_sites: {},
  get_monitoring_status: {},
  get_benchmark: { domain: "example.com" },
  get_recommendations: { domain: "example.com" },
  generate_schema: { domain: "example.com" },
  get_report: { domain: "example.com" },
  get_gtm_plan: { domain: "example.com" },
  get_sample_audit: {},
  check_upgrade_status: {},
  list_fixes: { domain: "example.com" },
  get_fix_facts: { domain: "example.com" },
  get_fix: { domain: "example.com" },
  confirm_facts: { domain: "example.com", facts: { name: "Example Bakery", city: "Hilo, HI" }, seen: SEEN },
  check_fix: { domain: "example.com", id: FIX_REQUEST.id },
};

async function connect(deps = makeDeps({ tier: "pro", client: richClient })) {
  const server = createServer(deps);
  const client = new Client({ name: "output-schema-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  // ARMS THE CLIENT-SIDE VALIDATOR, and that is the point of this line.
  //
  // The SDK client caches an output validator per tool from the tools/list
  // response, and runs it in callTool only if that cache was ever filled. A
  // client that never lists is therefore validating nothing — which is what
  // this suite used to be, and why it could assert that error results "are not
  // validated" while every real client, all of which list before they call, was
  // getting an McpError instead of the payload. Listing here makes the fake
  // client behave like the real ones, on BOTH paths below.
  await client.listTools();
  return client;
}

describe("declared output schemas", () => {
  it("says the competitor and issue lists are always empty, in both tools that publish them", async () => {
    // Every success returns them empty, and an empty new_issues read as "no new
    // issues": AI-visibility snapshots record neither competitors nor issues.
    // Read from the published schemas, so monitoring's `change` is held too.
    const said: Record<string, string> = {
      competitor_changes: "Always empty: AI-visibility snapshots record no competitors. Kept for clients that read it.",
      new_issues: "Always empty: AI-visibility snapshots record no audit issues. Kept for clients that read it.",
      resolved_issues: "Always empty: AI-visibility snapshots record no audit issues. Kept for clients that read it.",
    };
    const client = await connect();
    const { tools } = await client.listTools();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const schema = (name: string): any => tools.find((t) => t.name === name)!.outputSchema;
    const change = schema("get_monitoring_status").properties.sites.items.properties.change;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const monitored = (change.anyOf ?? [change]).find((branch: any) => branch.properties);
    for (const [key, sentence] of Object.entries(said)) {
      expect(schema("get_changes").properties[key].description, `get_changes ${key}`).toBe(sentence);
      expect(monitored.properties[key].description, `get_monitoring_status ${key}`).toBe(sentence);
    }
  });

  it("says when get_changes carries a note", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const schema: any = tools.find((t) => t.name === "get_changes")!.outputSchema;
    expect(schema.properties.note.description).toBe(
      "Present when skipped_snapshots is above 0, when the two snapshots compared were answered by different "
      + "engines, when newer measured snapshots were left out of the series, or when newer weekly re-audits measured "
      + "nothing of the business: which, and why, in words. Relay it.");
  });

  it("accepts a change different engines answered: null overall, engine deltas, and the note that says why", async () => {
    // The rule's whole output shape, validated against the published schemas:
    // a null score_delta, an overall_note beside it, and the engine changes
    // that are the real signal. A schema that still required a number would
    // turn every engine-set refusal into an output-validation error.
    const changes = {
      score_delta: null,
      engine_changes: [{ engine: "chatgpt", from: 40, to: 50, delta: 10 }],
      competitor_changes: [],
      new_issues: [],
      resolved_issues: [],
      from_captured_at: "2026-09-01T09:00:00Z",
      to_captured_at: "2026-09-08T09:00:00Z",
      overall_note: "The overall score is not compared: ChatGPT and Claude answered the earlier snapshot and ChatGPT "
        + "the later one, so the two scores were each computed over a different set of engines. Engines that answered "
        + "both are still compared one by one.",
    };
    expect(z.object(OUTPUT_SCHEMAS.get_changes).safeParse(changes).success).toBe(true);

    // A trend window carries the same shape; its schema is not exported on its
    // own, so it is reached through the tool's own trend schema.
    const trend = z.object(OUTPUT_SCHEMAS.get_ai_visibility).shape.trend;
    const window = trend.unwrap().shape.change_7d.unwrap();
    expect(window.safeParse({
      ...changes,
      window_days: 7,
      from_score: 40,
      to_score: 50,
      snapshots: 2,
    }).success).toBe(true);
  });

  it("every served tool declares one", () => {
    // The portal flags each tool that does not, so a new tool landing without
    // an entry in OUTPUT_SCHEMAS should fail here rather than in review.
    const missing = SERVED_TOOLS.filter((t) => !t.outputSchema).map((t) => t.name);
    expect(missing).toEqual([]);
    expect(SERVED_TOOLS).toHaveLength(20);
  });

  it("is published on the wire, so a client can read it before calling", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.outputSchema, tool.name).toBeDefined();
      // Objects, per the MCP spec — `structuredContent` is an object, and a
      // non-object root would be unrepresentable.
      expect(tool.outputSchema?.type, tool.name).toBe("object");
    }
  });

  /**
   * The fix flow's refusals that are RESULTS, not errors (get_fix's
   * confirm_first, confirm_facts' facts_changed and facts_not_read): they carry
   * structuredContent, so the same validator-armed client must accept them.
   */
  it.each([
    ["get_fix confirm_first", "get_fix", { getFix: async () => { throw new WaApiError("CONFIRM_FIRST", "Confirm your business facts first.", { status: 409, details: { code: "confirm_first", reason: "stale", confirm: CONFIRM_BLOCK, seen: SEEN } }); } }],
    ["get_fix confirm_first facts_not_read", "get_fix", { getFix: async () => { throw new WaApiError("CONFIRM_FIRST", "Not read yet.", { status: 409, details: { code: "confirm_first", reason: "facts_not_read", confirm: { ...CONFIRM_BLOCK, can_confirm: false } } }); } }],
    ["confirm_facts facts_changed", "confirm_facts", { confirmFacts: async () => { throw new WaApiError("FACTS_CHANGED", "Your site's facts changed.", { status: 409, details: { code: "facts_changed", confirm: CONFIRM_BLOCK } }); } }],
    ["confirm_facts facts_not_read", "confirm_facts", { confirmFacts: async () => { throw new WaApiError("FACTS_NOT_READ", "Not read yet.", { status: 409, details: { code: "facts_not_read" } }); } }],
  ] as const)("%s validates as a result", async (_label, name, client) => {
    const c = await connect(makeDeps({ tier: "pro", client: { ...richClient, ...client } }));
    const result = await c.callTool({ name, arguments: ARGS[name] ?? {} });
    const text = JSON.stringify(result);
    expect(text).not.toContain("Output validation error");
    expect(result.isError, text.slice(0, 300)).toBeFalsy();
    expect(z.object(OUTPUT_SCHEMAS[name]!).safeParse(result.structuredContent).success).toBe(true);
  });

  /**
   * The dashboard link (src/tools/dashboardLink.ts) is a root key on seven
   * tools' replies, and the roots are closed objects: an undeclared key fails
   * validation on both sides of the wire, so the field is checked here through
   * the validator-armed client, and the schemas are checked to publish it.
   */
  const DASHBOARD_TOOLS = [
    "run_audit", "get_ai_visibility", "get_monitoring_status", "compare_competitors",
    "get_recommendations", "get_gtm_plan", "track_site",
  ] as const;

  it.each(DASHBOARD_TOOLS)("%s: declares `dashboard`, and a reply carrying it validates", async (name) => {
    expect(Object.keys(OUTPUT_SCHEMAS[name]!), name).toContain("dashboard");
    expect(z.object(OUTPUT_SCHEMAS[name]!).safeParse({ dashboard: { url: 1 } }).success).toBe(false);

    const client = await connect(makeDeps({
      tier: "pro",
      client: { ...richClient, listTrackedDomains: async () => ({
        limit: 5, used: 1, remaining: 4,
        tracked: [{ domain: "example.com", cadence: "weekly", active: true, digest_enabled: true, last_audited_at: null, next_run_at: null }],
      }) },
    }));
    const result = await client.callTool({ name, arguments: ARGS[name] ?? {} });
    expect(JSON.stringify(result), name).not.toContain("Output validation error");
    expect(result.isError, name).toBeFalsy();
    const dashboard = (result.structuredContent as { dashboard?: { url: string; note: string } }).dashboard;
    expect(dashboard?.url, name).toMatch(
      name === "get_monitoring_status"
        ? /^https:\/\/website-auditor\.io\/dashboard\?src=/ // about all sites: the page that lists them
        : /^https:\/\/website-auditor\.io\/dashboard\?site=/);
    expect(z.object(OUTPUT_SCHEMAS[name]!).safeParse(result.structuredContent).success, name).toBe(true);
  });

  it("no other tool publishes `dashboard`", () => {
    for (const [name, shape] of Object.entries(OUTPUT_SCHEMAS)) {
      if ((DASHBOARD_TOOLS as readonly string[]).includes(name)) continue;
      expect(Object.keys(shape), name).not.toContain("dashboard");
    }
  });

  for (const spec of SERVED_TOOLS) {
    it(`${spec.name} returns something its own schema accepts`, async () => {
      const client = await connect();
      const result = await client.callTool({ name: spec.name, arguments: ARGS[spec.name] ?? {} });

      // An output-validation failure surfaces here, as an error result whose
      // message names it. Asserted explicitly because a bare `isError` check
      // would read the same for an unrelated upstream failure.
      const text = JSON.stringify(result);
      expect(text, `${spec.name} failed output validation`).not.toContain("Output validation error");
      expect(result.isError, `${spec.name}: ${text.slice(0, 300)}`).toBeFalsy();
      expect(result.structuredContent, spec.name).toBeDefined();

      // And again directly, so a failure names the offending field rather than
      // just reporting that the call errored.
      const parsed = z.object(OUTPUT_SCHEMAS[spec.name]).safeParse(result.structuredContent);
      expect(
        parsed.success ? null : JSON.stringify(parsed.error.issues, null, 2),
        `${spec.name} schema mismatch`,
      ).toBeNull();
    });
  }

  /**
   * The trend that loop validates for get_ai_visibility is a filled-in one.
   *
   * A null trend satisfies its nullable schema and proves nothing about the
   * shape behind it, and a null is what the loop validated while richClient's
   * history carried no run id for the trend to end at. This holds the comment
   * on richClient's history to what it says.
   */
  it("get_ai_visibility's trend reaches the caller filled in, both windows and its question note included", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "get_ai_visibility", arguments: ARGS.get_ai_visibility });
    expect(result.isError, JSON.stringify(result).slice(0, 300)).toBeFalsy();
    const content = result.structuredContent as {
      trend: { change_7d: unknown; change_30d: unknown; question_note?: unknown } | null;
      trend_note?: string;
    };
    expect(content.trend_note).toBeUndefined();
    expect(content.trend).not.toBeNull();
    expect(content.trend!.change_7d).toMatchObject({ skipped_snapshots: 0 });
    // The 30-day window passes over the audit in another market.
    expect(content.trend!.change_30d).toMatchObject({ skipped_snapshots: 1 });
    expect(content.trend!.question_note).toEqual(expect.any(String));
  });

  /**
   * A trend window that starts or ends at 0, through the same armed path.
   *
   * from_score and to_score are declared numbers, so a 0 published as null
   * fails the declared schema, and the successful call arrives as an
   * "Output validation error" instead. richClient cannot show that: none of
   * its scores is 0.
   */
  it("get_ai_visibility's trend window at 0, at either end, passes its own schema", async () => {
    const asked = {
      key: "q-example", business_name: "Example", name_source: "detected",
      business_location: "", market_scope: "global", queries: ["best example"],
    };
    const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
    // The newest is AUDITED_RUN's snapshot, the run richClient's runAudit returns, so the trend ends at it. That is
    // an /api/audit run, which the API stores with a null source; the earlier one is a weekly re-audit.
    const snapshot = (n: number, score: number, run_id: string, source: string | null) => ({
      captured_at: daysAgo(n), run_id, score, by_engine: { chatgpt: score }, is_simulated: false, source,
      question: asked,
    });
    for (const [from, to] of [[0, 55], [55, 0]] as const) {
      const client = await connect(makeDeps({
        tier: "pro",
        client: {
          ...richClient,
          getAiVisibilityHistory: async () => [
            snapshot(5, from, "an-earlier-run", "scheduled"),
            snapshot(1, to, AUDITED_RUN, null),
          ],
        },
      }));
      const result = await client.callTool({ name: "get_ai_visibility", arguments: ARGS.get_ai_visibility });
      const text = JSON.stringify(result);
      expect(text, `${from} to ${to} failed output validation`).not.toContain("Output validation error");
      expect(result.isError, `${from} to ${to}: ${text.slice(0, 300)}`).toBeFalsy();
      const trend = (result.structuredContent as { trend: { change_7d: unknown } | null }).trend;
      expect(trend?.change_7d, `${from} to ${to}`).toMatchObject({ from_score: from, to_score: to, score_delta: to - from });
    }
  });

  /**
   * A trend window with nothing to compare, through the same armed path.
   *
   * A window is null when it holds no earlier snapshot that asked the latest
   * one's question: for an audit whose newest like-for-like snapshot before it
   * is more than 7 days old, change_7d is null, and past 30 days both are.
   * richClient cannot show that, since its history fills both windows, and
   * neither can the test above. Before this test, a window that lost
   * `.nullable()` passed the whole suite, and every such call would then have
   * reached the caller as an "Output validation error", after its audit had run.
   */
  it("get_ai_visibility's trend with an empty window, or two, passes its own schema", async () => {
    const asked = {
      key: "q-example", business_name: "Example", name_source: "detected",
      business_location: "", market_scope: "global", queries: ["best example"],
    };
    const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
    // Each history ends at AUDITED_RUN's snapshot, an /api/audit run and so stored with a null source, after weekly
    // re-audits that asked the same question.
    const snapshot = (n: number, run_id: string, score: number, source: string | null) => ({
      captured_at: daysAgo(n), run_id, score, by_engine: { chatgpt: score }, is_simulated: false, source,
      question: asked,
    });
    const weekEmpty = [
      snapshot(20, "weekly-run-1", 40, "scheduled"),
      snapshot(10, "weekly-run-2", 50, "scheduled"),
      snapshot(1, AUDITED_RUN, 57, null),
    ];
    const bothEmpty = [snapshot(45, "weekly-run-1", 40, "scheduled"), snapshot(1, AUDITED_RUN, 57, null)];
    const cases = [
      {
        label: "the 7-day window empty beside a filled 30-day one",
        history: weekEmpty,
        change_7d: null,
        change_30d: {
          window_days: 30, from_score: 40, to_score: 57, score_delta: 17,
          engine_changes: [{ engine: "chatgpt", from: 40, to: 57, delta: 17 }],
          snapshots: 3, from_captured_at: weekEmpty[0]!.captured_at, skipped_snapshots: 0,
        },
      },
      { label: "both windows empty", history: bothEmpty, change_7d: null, change_30d: null },
    ];
    for (const { label, history, change_7d, change_30d } of cases) {
      const client = await connect(makeDeps({
        tier: "pro",
        client: { ...richClient, getAiVisibilityHistory: async () => history },
      }));
      const result = await client.callTool({ name: "get_ai_visibility", arguments: ARGS.get_ai_visibility });
      const text = JSON.stringify(result);
      expect(text, `${label} failed output validation`).not.toContain("Output validation error");
      expect(result.isError, `${label}: ${text.slice(0, 300)}`).toBeFalsy();
      const trend = (result.structuredContent as { trend: { change_7d: unknown; change_30d: unknown } | null }).trend;
      expect(trend, `${label}: the trend itself`).not.toBeNull();
      expect(trend!.change_7d, `${label}: change_7d`).toEqual(change_7d);
      expect(trend!.change_30d, `${label}: change_30d`).toEqual(change_30d);
    }
  });

  /**
   * The cards reach the wire, under a validator that is armed.
   *
   * This test was written with its own client because `connect` did not call
   * `listTools`, so nothing in this file compiled the PUBLISHED JSON Schema —
   * and the root of that schema carries `additionalProperties: false`, which
   * neither the SDK server's Zod parse (strip mode) nor the direct
   * `safeParse` above would have caught. Hanging `plan_phases` off the result
   * ROOT rather than inside `plan` would have shipped green.
   *
   * `connect` arms the validator for every tool now, so that mechanism is no
   * longer this test's job and the bespoke setup is gone. What is left is the
   * part the loop does not assert: that the phase cards actually survive to
   * the wire rather than merely failing to violate a schema.
   */
  it("get_gtm_plan's phase cards reach the caller intact", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "get_gtm_plan", arguments: ARGS.get_gtm_plan });
    expect(result.isError, JSON.stringify(result).slice(0, 300)).toBeFalsy();
    const plan = (result.structuredContent as { plan: { phases: unknown[] } }).plan;
    expect(plan.phases).toHaveLength(2);
  });

  /**
   * The other half of "guard the count, do not filter the rows".
   *
   * getGtmPlan counts actions defensively (a row it cannot read contributes
   * 0) but relays plan_phases exactly as it arrived — because filtering there
   * would turn `[null]` into `[]`, which is the engine's word for "this plan
   * took no card shape", and would serve two thirds of a paid plan as though
   * it were the whole thing. That decision is only safe while a malformed row
   * fails LOUDLY somewhere, and this is where: the declared schema refuses it
   * and names the offending path. If anyone ever adds that filter, this test
   * goes green-to-red by returning a success instead.
   */
  it("a phase row of the wrong shape is refused by name, not quietly served", async () => {
    const malformed = {
      getSubscription: async () => ({ tier: "pro" as const, status: "active" }),
      getGtmPlan: async () => ({
        plan_markdown: "# Plan", plan_sections: [], sources_used: [], model: "m",
        plan_phases: [null, "Days 31-60"],
      }),
    };
    const client = await connect(makeDeps({ tier: "pro", client: malformed as never }));
    const result = await client.callTool({ name: "get_gtm_plan", arguments: ARGS.get_gtm_plan });
    expect(result.isError).toBe(true);
    const text = JSON.stringify(result);
    expect(text).toContain("Output validation error");
    // The path, so the reader knows it is the engine's rows and not their call.
    expect(text).toMatch(/phases/);
  });

  /**
   * The rows a real response can actually carry, as opposed to the ones I wrote.
   *
   * This exists because the suite above could not have caught the bug it was
   * meant to: `richClient` replaces WaApiClient entirely, so every payload it
   * returns is complete BY CONSTRUCTION — the same assumption the schemas were
   * written under. A code review found five schemas requiring fields the client
   * passes through unnormalized, and all five were invisible here.
   *
   * So these payloads carry only what the code genuinely guarantees: whatever a
   * mapper computes, plus the keys a row cannot exist without. Everything else
   * is absent — not null, ABSENT, which is the case `.nullable()` does not
   * cover.
   */
  const sparseClient = {
    getSubscription: async () => ({ tier: "pro" as const, status: "active" }),
    // No name/url/details/recommendation: toAuditSummary copies them verbatim.
    runAudit: async () => ({
      runId: "abc123def456",
      report: { ...reachableReport(), results: [{ severity: "critical", module: "seo" }] },
      raw: {},
    }),
    getChanges: async () => ({
      score_delta: -4, engine_changes: [], competitor_changes: [], new_issues: [], resolved_issues: [],
    }),
    compareCompetitors: async () => ({
      ranking: [{ domain: "rival.com", score: null }],
      gaps: [], quota: { limit: null, remaining: null, audits_used: 0, audits_skipped: 0, cached_reused: 0, reset: null },
      skipped: [], summary: "",
    }),
    // A freshly-enrolled row: no next_run_at, no last_audited_at, no digest flag.
    listTrackedDomains: async () => ({ limit: 5, used: 1, remaining: 4, tracked: [{ domain: "example.com" }] }),
    // Two rows: one with no `latest` at all, and one whose latest snapshot
    // carries no score — the case that reaches the tool as `undefined` rather
    // than null, which the previous fixture missed entirely by omitting
    // `latest` and so only ever exercised the null path.
    getMonitoringStatus: async () => ({
      limit: 5,
      used: 2,
      remaining: 3,
      sites: [
        { domain: "example.com" },
        { domain: "scoreless.example", latest: { by_engine: {} } },
      ],
    }),
    getRecommendations: async () => ({ recommendations: [{ action: "Add FAQ schema" }] }),
    generateSchema: async () => ({ jsonld: {}, placement_notes: "" }),
    getReport: async () => ({ report_url: "", badge_html: "" }),
    // A heading with no body — the LLM-derived shape behind an unchecked cast.
    getGtmPlan: async () => ({
      plan_markdown: "## Week 1", plan_sections: [{ title: "Week 1" }], sources_used: [], model: "gpt-5",
    }),
    // The fix routes' payloads at their thinnest: what the API's shape checks
    // let through (fix.js: an array of fixes, a confirm block, a request and a
    // fix, a request and a check), nothing more.
    listFixes: async () => ({ fixes: [{}] }),
    getFixFacts: async () => ({ confirm: {}, name: "" }),
    getFix: async () => ({ request: {}, fix: {} }),
    confirmFacts: async () => ({ confirm: {}, seen: null }),
    checkFix: async () => ({ request: {}, check: {} }),
  };

  for (const spec of SERVED_TOOLS) {
    it(`${spec.name} accepts a MINIMAL upstream payload, not just a complete one`, async () => {
      const client = await connect(makeDeps({ tier: "pro", client: sparseClient }));
      const result = await client.callTool({ name: spec.name, arguments: ARGS[spec.name] ?? {} });
      const text = JSON.stringify(result);
      expect(text, `${spec.name} rejects a payload the client can really produce`)
        .not.toContain("Output validation error");
      expect(result.isError, `${spec.name}: ${text.slice(0, 300)}`).toBeFalsy();
    });
  }

  /**
   * The half of validation that is NOT symmetric, and that this suite asserted
   * backwards for as long as it existed.
   *
   * The SDK server skips output validation when `isError` is set (server/mcp.js
   * → validateToolOutput). The SDK client does not: callTool validates whenever
   * `structuredContent` is PRESENT, under a comment claiming it skips errors —
   *
   *     // Only validate structured content if present (not when there's an error)
   *     if (result.structuredContent) { ... }
   *
   * — a check on `isError` the code never performs. So while the server was
   * happily returning an AUTH_REQUIRED body under a schema describing a score
   * report, every listing client turned it into a thrown McpError. Declaring
   * output schemas had broken every gated tool for every unauthenticated
   * caller: the exact population a marketplace reviewer is, and the exact
   * funnel failure src/mcp/instructions.ts records twice.
   *
   * The fix is that error results carry no structuredContent at all
   * (src/mcp/server.ts → toCallResult). These tests hold that line from the
   * outside: they assert on what a real client RECEIVES, so the asymmetry
   * cannot come back silently.
   */
  const KEYLESS_OK = new Set(["get_sample_audit", "check_upgrade_status"]);

  for (const spec of SERVED_TOOLS) {
    if (KEYLESS_OK.has(spec.name)) continue;
    it(`${spec.name}: its keyless refusal REACHES a validator-armed client`, async () => {
      const client = await connect(makeDeps({ tier: "none" }));

      // Not `.rejects` — the whole bug was that this line threw. A refusal is a
      // result, and it has to arrive as one.
      const result = await client.callTool({ name: spec.name, arguments: ARGS[spec.name] ?? {} });

      expect(result.isError, spec.name).toBe(true);
      expect(result.structuredContent, `${spec.name} must not carry a schema-violating body`).toBeUndefined();

      // The payload the model reads, intact, in the field no validator inspects.
      const payload = errorPayload(result);
      expect(payload.code, spec.name).toBe("AUTH_REQUIRED");
      expect(payload.upgrade_url, spec.name).toContain("website-auditor.io");
      // The three actionable things a keyless user is owed. Their absence is
      // not a formatting regression — it IS the funnel failure.
      expect(payload.message, `${spec.name} must name the free sample`).toContain("get_sample_audit");
      expect(payload.message, `${spec.name} must state the price`).toContain(PRICE);
      expect(payload.message, `${spec.name} must offer the trial`).toContain("free trial");
    });
  }

  it("the two keyless-capable tools still answer normally to the same client", async () => {
    // The guard against fixing the above by making everything an error: these
    // two are a marketplace reviewer's only working calls without a key, and
    // they validate on the client like any other success.
    const client = await connect(makeDeps({ tier: "none" }));
    for (const name of KEYLESS_OK) {
      const result = await client.callTool({ name, arguments: ARGS[name] ?? {} });
      expect(result.isError, name).toBeFalsy();
      expect(result.structuredContent, name).toBeDefined();
    }
  });
});
