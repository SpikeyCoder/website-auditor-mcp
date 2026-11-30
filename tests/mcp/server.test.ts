import { PRICE } from "../../src/tools/upgrade.js";
import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../../src/mcp/server.js";
import { SERVED_TOOLS } from "../../src/tools/registry.js";
import { makeDeps, errorPayload } from "../helpers.js";

async function connect(deps = makeDeps({ tier: "pro" })) {
  const server = createServer(deps);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, server };
}

describe("MCP server (end-to-end over in-memory transport)", () => {
  it("lists all 20 served tools (Phase-0 + scheduled-monitoring + Phase-1 reads + the fix tools + check_upgrade_status + get_sample_audit) with verbatim names", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "check_fix",
        "check_upgrade_status",
        "compare_competitors",
        "confirm_facts",
        "generate_schema",
        "get_fix",
        "get_fix_facts",
        "list_fixes",
        "get_ai_visibility",
        "get_benchmark",
        "get_changes",
        "get_monitoring_status",
        "get_gtm_plan",
        "get_recommendations",
        "get_report",
        "get_sample_audit",
        "list_tracked_sites",
        "run_audit",
        "track_site",
        "untrack_site",
      ].sort(),
    );
    const av = tools.find((t) => t.name === "get_ai_visibility")!;
    expect(av.description).toContain("does ChatGPT/Perplexity/Claude/Gemini/Copilot recommend");
  });

  it("carries accurate per-tool annotations — all three hints on every tool", async () => {
    // Accuracy matters, not just presence: mislabeled annotations are a listed
    // rejection reason in the OpenAI plugin review, in BOTH directions. The
    // hints come from ToolSpec.effect (EFFECTS in src/tools/registry.ts, where
    // the definitions and the open-world rule are written down); this pins the
    // result for every served tool by name, with no fallback, so a tool given
    // the wrong effect fails.
    //   read-only, closed-world — reads what the service holds (the caller's
    //     audits and account, benchmark aggregates), generate_schema's
    //     template, the bundled sample.
    //   not read-only, open-world — run_audit, get_ai_visibility and
    //     compare_competitors start audits (a stored report, daily quota).
    //     Nothing is deleted.
    //   get_gtm_plan — spends one of the daily plan allowance (not read-only);
    //     written from the stored audit with no web search → closed-world.
    //     The portal flagged the three audit tools on 2026-10-05 UTC.
    //   track_site — enrolls a domain in weekly audits (open-world); with
    //     enabled:false it makes untrack_site's hard delete → destructive.
    //   untrack_site — that delete, on the caller's own account → destructive,
    //     closed-world.
    //   list_fixes, get_fix_facts — read what the service holds → read-only.
    //   get_fix — records the press ("Get this fix"): not read-only, nothing
    //     deleted, written from stored facts → closed-world.
    //   confirm_facts — stores the owner's confirmation as a new row that
    //     supersedes the earlier one → destructive (OpenAI 6.3: overwriting is,
    //     and an undo does not justify false; the portal flagged false
    //     2026-11-29), closed-world.
    //   check_fix — fetches the member's live site and records what it found
    //     → not read-only, open-world.
    const { client } = await connect();
    const { tools } = await client.listTools();
    const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
    const spends = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
    const expected: Record<string, { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean }> = {
      get_changes: read,
      get_benchmark: read,
      get_recommendations: read,
      get_report: read,
      check_upgrade_status: read,
      list_tracked_sites: read,
      get_monitoring_status: read,
      generate_schema: read,
      get_sample_audit: read,
      run_audit: spends,
      get_ai_visibility: spends,
      compare_competitors: spends,
      // Spends a daily plan; written from the stored audit, no web search.
      get_gtm_plan: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      track_site: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      untrack_site: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      list_fixes: read,
      get_fix_facts: read,
      get_fix: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      confirm_facts: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      check_fix: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    };
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(expected).sort());
    for (const tool of tools) {
      const want = expected[tool.name]!;
      const spec = SERVED_TOOLS.find((t) => t.name === tool.name)!;
      expect({ name: tool.name, ...tool.annotations }).toEqual({ name: tool.name, title: spec.title, ...want });
      expect(spec.title.trim()).not.toBe("");
      // What ChatGPT and Codex read must not contradict the hint.
      if (!want.readOnlyHint) expect(tool.description ?? "", tool.name).not.toMatch(/read[- ]?only|no side effects?/i);
    }
  });

  it("calls get_ai_visibility and returns structured content on success", async () => {
    const { client } = await connect(makeDeps({ tier: "pro" }));
    const res = await client.callTool({ name: "get_ai_visibility", arguments: { domain: "example.com" } });
    expect(res.isError).toBeFalsy();
    const structured = res.structuredContent as { score: number; by_engine: Record<string, number> };
    expect(structured.score).toBe(62);
    expect(structured.by_engine.chatgpt).toBe(75);
  });

  it("surfaces a Pro-gated tool failure as an MCP error result with upgrade URL", async () => {
    const { client } = await connect(makeDeps({ tier: "free" }));
    const res = await client.callTool({ name: "get_changes", arguments: { domain: "example.com" } });
    expect(res.isError).toBe(true);
    const errObj = errorPayload(res);
    expect(errObj.code).toBe("PRO_REQUIRED");
    expect(errObj.upgrade_url).toContain("website-auditor.io");
  });

  it("rejects unknown/misspelled tool names", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "get_ai_visibilty", arguments: { domain: "example.com" } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain("not found");
  });
});

describe("keyless discovery — what a developer with no API key can actually do", () => {
  // The funnel problem this suite guards. The server's `instructions` string is
  // injected into the model's system prompt at handshake, and it used to say
  // "Every tool requires an active Website Auditor subscription — there is no
  // free API tier." A model reading that with no key configured simply tells the
  // user to subscribe WITHOUT calling anything: no tool call, no error payload,
  // no upgrade link in the chat, and no telemetry row. Production bore that out
  // — 102 keyless sessions produced 1 tool call.
  const keyless = () => makeDeps({ config: { apiKey: undefined } as never });

  it("registers every tool with no key configured, so the surface is discoverable", async () => {
    const { client } = await connect(keyless());
    const { tools } = await client.listTools();
    expect(tools.length).toBe(20);
  });

  it("instructions point a keyless model at the free demo instead of refusing", async () => {
    const server = createServer(keyless());
    const instructions = (server as unknown as { server: { _instructions?: string } }).server._instructions ?? "";
    expect(instructions).toContain("get_sample_audit");
    expect(instructions).toContain(PRICE);
    // Must not read as a flat "everything is blocked" — that is what suppressed
    // the tool call in the first place.
    expect(instructions).not.toMatch(/Every tool requires an active Website Auditor subscription/);
  });

  it("the demo tool advertises itself as needing no key, in the text the model reads", async () => {
    const { client } = await connect(keyless());
    const { tools } = await client.listTools();
    const sample = tools.find((t) => t.name === "get_sample_audit")!;
    expect(sample).toBeDefined();
    expect(sample.description.toLowerCase()).toMatch(/no api key|without an api key|no key/);
  });
});
