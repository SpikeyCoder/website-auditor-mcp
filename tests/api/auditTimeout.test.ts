/**
 * An audit gets its own, longer timeout (WA_AUDIT_TIMEOUT_MS, by default as
 * long as a tool call's budget allows: 219s).
 *
 * The API waits up to 180s for the audit engine, then answers. At this
 * server's shared 120s, run_audit gave up first: mcp_events (Nov 2026) holds
 * five TIMEOUTs at ~120.3s, one of them an audit the engine finished at 148s
 * and the API would have delivered. A tool cuts it to what is left of its
 * budget, never below the shared timeout. compare_competitors gives it to the
 * member's own site and to each competitor it starts; the window in which it
 * may start one is built on the shared timeout (latestStart = deadline -
 * AFTER_AUDIT_MS - requestTimeoutMs).
 */
import { describe, it, expect, vi } from "vitest";
import { loadConfig, auditTimeoutWithin, TOOL_CALL_BUDGET_MS, AFTER_AUDIT_MS } from "../../src/config.js";
import { WaApiClient } from "../../src/api/client.js";
import { WaApiError } from "../../src/api/errors.js";
import { compareCompetitors } from "../../src/tools/compareCompetitors.js";
import { runAudit as runAuditTool } from "../../src/tools/runAudit.js";
import { getAiVisibility, AFTER_TREND_MS } from "../../src/tools/getAiVisibility.js";
import { makeDeps } from "../helpers.js";
import { reachableReport } from "../fixtures/reports.js";
import type { AuditResponse } from "../../src/api/client.js";

const baseCfg = {
  apiBaseUrl: "https://api.test",
  siteUrl: "https://website-auditor.io",
  apiKey: "wa_test",
  requestTimeoutMs: 120000,
};

/** A fetch that answers only when aborted, and records when that was. */
function stallingFetch() {
  const abortedAfter: number[] = [];
  const fetch = vi.fn((_url: unknown, init: { signal: AbortSignal }) => {
    const started = Date.now();
    return new Promise<Response>((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        abortedAfter.push(Date.now() - started);
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, abortedAfter };
}

/** A fetch whose answer starts at once and whose body stops partway, until aborted. */
function partWayFetch(status: number) {
  return vi.fn(async (_url: unknown, init: { signal: AbortSignal }) => new Response(new ReadableStream({
    start(ctrl) {
      ctrl.enqueue(new TextEncoder().encode('{"run_id":"r1",'));
      init.signal.addEventListener("abort", () =>
        ctrl.error(Object.assign(new Error("aborted"), { name: "AbortError" })));
    },
  }), { status, headers: { "content-type": "application/json" } })) as unknown as typeof globalThis.fetch;
}

async function timeoutOf(cfg: Record<string, unknown>, params: Record<string, unknown> = {}) {
  const { fetch, abortedAfter } = stallingFetch();
  const client = new WaApiClient(cfg as never, { fetch });
  const err = await client.runAudit({ domain: "example.com", ...params }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(WaApiError);
  expect((err as WaApiError).code).toBe("TIMEOUT");
  return abortedAfter[0]!;
}

describe("the audit timeout", () => {
  it("defaults to what a tool call's budget allows and reads WA_AUDIT_TIMEOUT_MS", () => {
    expect(loadConfig({}).auditTimeoutMs).toBe(219000);
    expect(loadConfig({}).requestTimeoutMs).toBe(120000);
    expect(loadConfig({ WA_AUDIT_TIMEOUT_MS: "200000" }).auditTimeoutMs).toBe(200000);
  });

  it("is what runAudit waits for, not the shared request timeout", async () => {
    const waited = await timeoutOf({ ...baseCfg, requestTimeoutMs: 20, auditTimeoutMs: 150 });
    expect(waited).toBeGreaterThanOrEqual(140);
  });

  it("covers the whole answer, its body included", async () => {
    const client = new WaApiClient({ ...baseCfg, requestTimeoutMs: 20, auditTimeoutMs: 40 } as never, { fetch: partWayFetch(200) });
    const err = await client.runAudit({ domain: "example.com" }).catch((e: unknown) => e) as WaApiError;
    expect(err.code).toBe("TIMEOUT");
    expect(err.details).toMatchObject({ upstream_status: 200 });
  });

  it.each([[401, "INVALID_KEY"], [429, "OVER_QUOTA"], [503, "UPSTREAM_ERROR"]])(
    "keeps what a %i says when its body does not arrive", async (status, code) => {
      const client = new WaApiClient({ ...baseCfg, requestTimeoutMs: 20, auditTimeoutMs: 40 } as never, { fetch: partWayFetch(status) });
      await expect(client.runAudit({ domain: "example.com" })).rejects.toMatchObject({ code, status });
      await expect(client.getSubscription()).rejects.toMatchObject({ code, status });
    });

  it("is the same on every other call", async () => {
    const client = new WaApiClient({ ...baseCfg, requestTimeoutMs: 20 } as never, { fetch: partWayFetch(200) });
    const calls: Array<Promise<unknown>> = [
      client.getSubscription(), client.listTrackedDomains(), client.getMonitoringStatus(),
      client.getBenchmark({ domain: "example.com" }), client.getRecommendations({ domain: "example.com" }),
      client.getReport({ domain: "example.com" }), client.generateSchema({ domain: "example.com" }),
      client.getAiVisibilityHistory({ domain: "example.com" }),
    ];
    for (const outcome of await Promise.allSettled(calls)) {
      expect(outcome).toMatchObject({ status: "rejected", reason: { code: "TIMEOUT" } });
    }
    for (const write of [client.trackSite({ domain: "example.com" }), client.untrackSite({ domain: "example.com" })]) {
      const err = await write.catch((e: unknown) => e) as WaApiError;
      expect(err.code).toBe("TIMEOUT");
      expect(err.message).toContain("check with list_tracked_sites");
      expect(err.details).toMatchObject({ maybe_recorded: true });
    }
  });

  it("yields to a timeout the caller names", async () => {
    const waited = await timeoutOf({ ...baseCfg, requestTimeoutMs: 1000, auditTimeoutMs: 1000 }, { timeoutMs: 20 });
    expect(waited).toBeLessThan(500);
  });

  it("falls back to the request timeout in a config without one", async () => {
    const waited = await timeoutOf({ ...baseCfg, requestTimeoutMs: 20 });
    expect(waited).toBeLessThan(500);
  });

  it("compare_competitors gives its own site and competitors started in time the audit timeout, within the budget", async () => {
    const asked: Array<number | undefined> = [];
    const runAudit = vi.fn(async ({ domain, timeoutMs }: { domain: string; timeoutMs?: number }): Promise<AuditResponse> => {
      asked.push(timeoutMs);
      return { runId: `r-${domain}`, report: reachableReport({ base_url: `https://${domain}` }), raw: {} };
    });
    const deps = makeDeps({ tier: "pro", client: { runAudit } });
    const auditTimeout = 190000;
    deps.config.auditTimeoutMs = auditTimeout;
    await compareCompetitors({ domain: "acme.com", competitors: ["rival.com", "other.com"] }, deps);
    expect(asked).toHaveLength(3);
    // The primary: the audit timeout, within what is left of the 225s deadline.
    expect(asked[0]).toBeGreaterThan(deps.config.requestTimeoutMs);
    expect(asked[0]).toBeLessThanOrEqual(auditTimeout);
    // Competitors started at once: the audit timeout too, cut to what is left.
    expect(asked.slice(1).every((t) => t! > deps.config.requestTimeoutMs && t! <= auditTimeout)).toBe(true);
  });
});

describe("the tool call's budget", () => {
  const cfg = { requestTimeoutMs: 120000, auditTimeoutMs: 190000 };

  it("leaves the audit timeout alone when there is time for it", () => {
    expect(auditTimeoutWithin(cfg, 1_000 + TOOL_CALL_BUDGET_MS, 1_000)).toBe(190000);
  });

  it("cuts it to what is left after a slow gate, never below the request timeout", () => {
    // The audit leaves AFTER_AUDIT_MS for the reads after it.
    expect(auditTimeoutWithin(cfg, 225_000, 60_000)).toBe(165000 - AFTER_AUDIT_MS);
    expect(auditTimeoutWithin(cfg, 225_000, 200_000)).toBe(120000);
  });

  it("holds get_ai_visibility's trend read to what the audit left", async () => {
    vi.useFakeTimers();
    try {
      // A slow sign-in took 60s, and the audit answers at the last moment its
      // own (cut) timeout allows.
      const runAudit = vi.fn(async ({ timeoutMs }: { timeoutMs?: number }): Promise<AuditResponse> => {
        await new Promise((r) => setTimeout(r, timeoutMs!));
        return { runId: "r1", report: reachableReport(), raw: {} };
      });
      const getAiVisibilityHistory = vi.fn(async (_p: { domain: string; timeoutMs?: number }) => []);
      const deps = makeDeps({ tier: "pro", client: { runAudit, getAiVisibilityHistory } });
      deps.config.auditTimeoutMs = 190000;
      deps.receivedAt = Date.now() - 60_000;
      const done = getAiVisibility({ domain: "example.com" }, deps);
      await vi.advanceTimersByTimeAsync(TOOL_CALL_BUDGET_MS);
      await done;
      // The audit got 225 - 60 - 6 = 159s and ended 6s before the deadline:
      // the trend read gets those 6s less the 3s for the reads after it.
      expect(runAudit.mock.calls[0][0].timeoutMs).toBe(TOOL_CALL_BUDGET_MS - 60_000 - AFTER_AUDIT_MS);
      expect(getAiVisibilityHistory.mock.calls[0][0].timeoutMs).toBe(AFTER_AUDIT_MS - AFTER_TREND_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds the trend's history read, body and all", async () => {
    const stalling = vi.fn(async (_url: unknown, init: { signal: AbortSignal }) => {
      const stream = new ReadableStream({
        start(ctrl) {
          init.signal.addEventListener("abort", () => ctrl.error(Object.assign(new Error("aborted"), { name: "AbortError" })));
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
    });
    const client = new WaApiClient(baseCfg as never, { fetch: stalling as unknown as typeof fetch });
    const started = Date.now();
    const e = await client.getAiVisibilityHistory({ domain: "example.com", timeoutMs: 50 }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(WaApiError);
    expect((e as WaApiError).code).toBe("TIMEOUT");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("runs from when the request arrived, so a slow sign-in counts", async () => {
    const asked: Array<number | undefined> = [];
    const runAudit = vi.fn(async ({ timeoutMs }: { timeoutMs?: number }): Promise<AuditResponse> => {
      asked.push(timeoutMs);
      return { runId: "r1", report: reachableReport(), raw: {} };
    });
    const deps = makeDeps({ tier: "pro", client: { runAudit } });
    deps.config.auditTimeoutMs = 190000;
    // The request arrived 80s ago: a slow sign-in before the tool was entered.
    deps.receivedAt = Date.now() - 80_000;
    await runAuditTool({ domain: "example.com" }, deps);
    expect(asked[0]).toBeLessThanOrEqual(TOOL_CALL_BUDGET_MS - 80_000 - AFTER_AUDIT_MS + 50);
    expect(asked[0]).toBeGreaterThanOrEqual(deps.config.requestTimeoutMs);
  });

  it("is what run_audit and get_ai_visibility send", async () => {
    for (const tool of [runAuditTool, getAiVisibility]) {
      const asked: Array<number | undefined> = [];
      const runAudit = vi.fn(async ({ timeoutMs }: { timeoutMs?: number }): Promise<AuditResponse> => {
        asked.push(timeoutMs);
        return { runId: "r1", report: reachableReport(), raw: {} };
      });
      const deps = makeDeps({ tier: "pro", client: { runAudit } });
      deps.config.auditTimeoutMs = 190000;
      await tool({ domain: "example.com" }, deps);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toBeGreaterThan(deps.config.requestTimeoutMs);
      expect(asked[0]).toBeLessThanOrEqual(190000);
    }
  });
});

describe("timeout settings", () => {
  it("a timeout of 0 or less, past setTimeout's range, or not a number falls back, and says so", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const bad of ["0", "-5", "3000000000", "190s", "3e5"]) {
        expect(loadConfig({ WA_AUDIT_TIMEOUT_MS: bad }).auditTimeoutMs).toBe(219000);
      }
      expect(loadConfig({ WA_REQUEST_TIMEOUT_MS: "0" }).requestTimeoutMs).toBe(120000);
      expect(said).toHaveBeenCalledTimes(6);
      expect(String(said.mock.calls[0][0])).toContain("WA_AUDIT_TIMEOUT_MS");
      expect(String(said.mock.calls[5][0])).toContain("WA_REQUEST_TIMEOUT_MS");
      said.mockClear();
      loadConfig({ WA_AUDIT_TIMEOUT_MS: "200000", WA_REQUEST_TIMEOUT_MS: "" });
      expect(said).not.toHaveBeenCalled();
      said.mockClear();
      expect(loadConfig({ WA_REQUEST_TIMEOUT_MS: "two minutes" }).requestTimeoutMs).toBe(120000);
      expect(said).toHaveBeenCalledTimes(1);
      said.mockClear();
      // One line for one bad setting, never "read as" for a value it threw away.
      loadConfig({ WA_REQUEST_TIMEOUT_MS: "-5" });
      expect(said).toHaveBeenCalledTimes(1);
      expect(String(said.mock.calls[0][0])).not.toContain("read as");
    } finally {
      said.mockRestore();
    }
  });

  it("is never shorter than a request timeout raised by hand", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(loadConfig({ WA_REQUEST_TIMEOUT_MS: "250000" }).auditTimeoutMs).toBe(250000);
      expect(said.mock.calls.map((c) => String(c[0])).join("\n")).toContain("starts few or none");
      expect(said.mock.calls.map((c) => String(c[0])).join("\n")).toContain("audits wait at least that long");
      said.mockClear();
      expect(loadConfig({ WA_REQUEST_TIMEOUT_MS: "250000", WA_AUDIT_TIMEOUT_MS: "200000" }).auditTimeoutMs)
        .toBe(250000);
      expect(String(said.mock.calls[0][0])).toContain("below WA_REQUEST_TIMEOUT_MS");
    } finally {
      said.mockRestore();
    }
  });

  it("reads WA_REQUEST_TIMEOUT_MS as it always did, and says so when it is not plain digits", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const cfg = loadConfig({ WA_REQUEST_TIMEOUT_MS: "60000ms" });
      expect(cfg.requestTimeoutMs).toBe(60000);
      expect(cfg.auditTimeoutMs).toBe(219000);
      expect(said).toHaveBeenCalledTimes(1);
      expect(String(said.mock.calls[0][0])).toContain("read as 60000 ms");
    } finally {
      said.mockRestore();
    }
  });

  it("reads a request timeout of under a second, not in plain digits, as the default", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const bad of ["120s", "1e5", "1.5e5", "120"]) {
        expect(loadConfig({ WA_REQUEST_TIMEOUT_MS: bad }).requestTimeoutMs).toBe(120000);
      }
      expect(said).toHaveBeenCalledTimes(4);
      // Both settings are read the same way.
      expect(loadConfig({ WA_AUDIT_TIMEOUT_MS: "210000ms" }).auditTimeoutMs).toBe(210000);
    } finally {
      said.mockRestore();
    }
  });

  it("says when compare_competitors has next to no time to start a competitor", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      loadConfig({ WA_REQUEST_TIMEOUT_MS: "218500" });
      expect(said.mock.calls.map((c) => String(c[0])).join("\n")).toContain("500 ms to start a competitor");
    } finally {
      said.mockRestore();
    }
  });

  it("says that an audit timeout past a tool call's budget is cut to it", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      loadConfig({ WA_AUDIT_TIMEOUT_MS: "222000" });
      expect(said).toHaveBeenCalledTimes(1);
      expect(String(said.mock.calls[0][0])).toContain(`budget`);
      said.mockClear();
      loadConfig({});
      expect(said).not.toHaveBeenCalled();
    } finally {
      said.mockRestore();
    }
  });
});

describe("the dashboard link's tier lookup after an audit", () => {
  it("gets what is left of the call, between the tracked read's limit and the request timeout", async () => {
    const { tierTimeoutWithin } = await import("../../src/tools/dashboardLink.js");
    const cfg = { requestTimeoutMs: 120000 };
    expect(tierTimeoutWithin(cfg, 100_000, 0)).toBe(98_500);
    expect(tierTimeoutWithin(cfg, 200_000, 0)).toBe(120000);
    expect(tierTimeoutWithin(cfg, 2_000, 0)).toBe(1500);
  });
});
