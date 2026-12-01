/**
 * scripts/check-hosted.mjs: do the two hosted services (ChatGPT's and Claude's) run the same server?
 *
 * They are one source deployed twice, and a hosted release deploys both by hand (RELEASING.md): deploying one leaves
 * the other's users on the old build, and a deploy from the wrong folder replaces a service with another app
 * entirely (the deploy finishes normally and the tools answer 404). Nothing warned of either. The script asks each
 * service the three read-only questions a client asks first (/health, initialize, tools/list), says whether they
 * agree, and says plainly when a service does not answer as this server.
 *
 * Driven here against two local stand-ins, so it needs no network and calls no tool.
 */
import { describe, it, expect, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(__dirname, "..");
const SCRIPT = join(ROOT, "scripts", "check-hosted.mjs");

interface Fake {
  /** /health's answer (default: this server at `version`). */
  health?: unknown;
  version?: string;
  /** The version initialize reports (default: `version`). */
  initVersion?: string;
  tools?: string[];
  /** Answer initialize as an event stream, as a Streamable HTTP server may. */
  sse?: boolean;
  /** The service is something else: /health answers another shape and /mcp is 404. */
  otherApp?: boolean;
  /** The service is something else with no /health at all: every path is a 404 with no JSON. */
  noHealth?: boolean;
  /** tools/list names a tool twice. */
  duplicateTool?: boolean;
  /** Serve tools/list in pages of this many (with a nextCursor), as the protocol allows. */
  pageSize?: number;
}
const TOOLS = ["run_audit", "get_report", "check_upgrade_status"];

const open: Server[] = [];
const seen: string[] = [];

/** tools/list's answer: all the tools, or one page of them and the cursor for the next. */
function listPage(o: Fake, cursor: string | undefined) {
  const names = o.duplicateTool ? [...(o.tools ?? TOOLS), (o.tools ?? TOOLS)[0]!] : (o.tools ?? TOOLS);
  if (!o.pageSize) return { tools: names.map((name) => ({ name })) };
  const from = cursor ? Number(cursor) : 0;
  const next = from + o.pageSize;
  return { tools: names.slice(from, next).map((name) => ({ name })), ...(next < names.length ? { nextCursor: String(next) } : {}) };
}

function fake(o: Fake = {}): Promise<string> {
  const version = o.version ?? "1.0.32";
  return new Promise((done) => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const method = body ? (JSON.parse(body) as { method?: string }).method : undefined;
        seen.push(`${req.method} ${req.url}${method ? ` ${method}` : ""}`);
        const json = (status: number, value: unknown) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(value));
        };
        if (o.noHealth) {
          res.writeHead(404, { "content-type": "text/html" });
          return void res.end("<h1>Not found</h1>");
        }
        if (o.otherApp) return req.url === "/health" ? json(200, { status: "ok", timestamp: "2026-12-01T02:18:09.750Z" }) : json(404, { error: "Not found" });
        if (req.method === "GET" && req.url === "/health") return json(200, o.health ?? { ok: true, version });
        if (req.method === "POST" && req.url === "/mcp") {
          const result =
            method === "initialize"
              ? { protocolVersion: "2025-06-18", serverInfo: { name: "website-auditor", version: o.initVersion ?? version }, instructions: "x" }
              : listPage(o, (JSON.parse(body) as { params?: { cursor?: string } }).params?.cursor);
          const reply = { jsonrpc: "2.0", id: 1, result };
          if (o.sse) {
            res.writeHead(200, { "content-type": "text/event-stream" });
            return void res.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
          }
          return json(200, reply);
        }
        return json(404, { error: "Not found" });
      });
    });
    open.push(server);
    server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

function run(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: ROOT });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => done({ code, out }));
  });
}

afterEach(() => {
  while (open.length) open.pop()!.close();
  seen.length = 0;
});

describe("the two hosted services agree", () => {
  it("exits 0 and says the version and the tool count they share", async () => {
    const [a, b] = [await fake(), await fake()];
    const { code, out } = await run(["--chatgpt", a, "--claude", b]);
    expect(code).toBe(0);
    expect(out).toContain("1.0.32");
    expect(out).toMatch(/3 tools/);
    expect(out).toMatch(/agree/i);
    // Each line carries the address it asked.
    expect(out).toContain(a);
    expect(out).toContain(b);
  });

  it("reads an event-stream reply as well as a JSON one", async () => {
    const [a, b] = [await fake({ sse: true }), await fake()];
    expect((await run(["--chatgpt", a, "--claude", b])).code).toBe(0);
  });

  it("reads every page of tools/list, so services that page differently still agree, and a tool on a later page is seen", async () => {
    const [a, b] = [await fake({ pageSize: 1 }), await fake()];
    expect((await run(["--chatgpt", a, "--claude", b])).code).toBe(0);
    const [c, d] = [await fake({ pageSize: 2, tools: [...TOOLS, "get_gtm_plan"] }), await fake()];
    const { code, out } = await run(["--chatgpt", c, "--claude", d]);
    expect(code).toBe(1);
    expect(out).toContain("get_gtm_plan");
  });

  it("only asks what a client asks first: /health, initialize and tools/list, and calls no tool", async () => {
    const [a, b] = [await fake(), await fake()];
    await run(["--chatgpt", a, "--claude", b]);
    expect([...new Set(seen)].sort()).toEqual(["GET /health", "POST /mcp initialize", "POST /mcp tools/list"]);
  });
});

describe("they do not agree", () => {
  it("exits 1 and names both versions when one service is on another version", async () => {
    const [a, b] = [await fake({ version: "1.0.31" }), await fake({ version: "1.0.32" })];
    const { code, out } = await run(["--chatgpt", a, "--claude", b]);
    expect(code).toBe(1);
    expect(out).toContain("1.0.31");
    expect(out).toContain("1.0.32");
    expect(out).toMatch(/ChatGPT/);
    expect(out).toMatch(/Claude/);
  });

  it("exits 1 and names a tool that only one service has", async () => {
    const [a, b] = [await fake({ tools: [...TOOLS, "get_gtm_plan"] }), await fake()];
    const { code, out } = await run(["--chatgpt", a, "--claude", b]);
    expect(code).toBe(1);
    expect(out).toContain("get_gtm_plan");
  });

  it("exits 1 when a service's /health and initialize name different versions (traffic split across two builds)", async () => {
    const [a, b] = [await fake({ version: "1.0.32", initVersion: "1.0.31" }), await fake()];
    const { code, out } = await run(["--chatgpt", a, "--claude", b]);
    expect(code).toBe(1);
    expect(out).toMatch(/health.*initialize|initialize.*health/is);
  });

  it("with --expect, exits 1 when the live version is not the one just released, and 0 when it is", async () => {
    const [a, b] = [await fake(), await fake()];
    const behind = await run(["--chatgpt", a, "--claude", b, "--expect", "1.0.33"]);
    expect(behind.code).toBe(1);
    expect(behind.out).toContain("1.0.33");
    expect((await run(["--chatgpt", a, "--claude", b, "--expect", "1.0.32"])).code).toBe(0);
  });
});

describe("a service that does not answer as this server", () => {
  it("exits 2 and says the wrong code may be live, when /health answers as another app and /mcp is 404", async () => {
    const [other, ok] = [await fake({ otherApp: true }), await fake()];
    const { code, out } = await run(["--chatgpt", other, "--claude", ok]);
    expect(code).toBe(2);
    expect(out).toMatch(/ChatGPT/);
    expect(out).toMatch(/not this server|wrong code/i);
    // The healthy one is still reported, so the output says which service is the problem.
    expect(out).toMatch(/Claude.*1\.0\.32/s);
  });

  it("says 'not this server', not 'unreachable', when /health answers an HTTP error with no JSON (another app without /health)", async () => {
    const [other, ok] = [await fake({ noHealth: true }), await fake()];
    const { code, out } = await run(["--chatgpt", other, "--claude", ok]);
    expect(code).toBe(2);
    expect(out).toMatch(/not this server/i);
    expect(out).toMatch(/HTTP 404/);
    expect(out).toMatch(/wrong code/i);
    expect(out).not.toMatch(/could not be reached/i);
  });

  it("exits 2 when a service lists a tool twice, so a repeated name cannot pass for agreement", async () => {
    const [a, b] = [await fake({ duplicateTool: true }), await fake()];
    const { code, out } = await run(["--chatgpt", a, "--claude", b]);
    expect(code).toBe(2);
    expect(out).toMatch(/twice|no name/i);
  });

  it("exits 2 when a service cannot be reached", async () => {
    const [a, b] = [await fake(), await fake()];
    const dead = a.replace(/:\d+$/, ":1");
    const { code, out } = await run(["--chatgpt", dead, "--claude", b]);
    expect(code).toBe(2);
    expect(out).toMatch(/ChatGPT/);
    expect(out).toMatch(/could not be reached/i);
    // The address asked is on the line, so a mistyped override can be seen.
    expect(out).toContain(dead);
  });
});

describe("it asks two different services", () => {
  it("exits 2, and says why, when both flags name the same address, since a service always agrees with itself", async () => {
    const a = await fake();
    const { code, out } = await run(["--chatgpt", a, "--claude", `${a}/`]);
    expect(code).toBe(2);
    expect(out).toMatch(/same address/);
    expect(seen).toEqual([]);
  });
});

describe("it always runs", () => {
  it("checks and reports when started through a symlinked path, not silently exiting 0 (macOS's /tmp is a link)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-hosted-link-"));
    try {
      const link = join(dir, "check-hosted.mjs");
      symlinkSync(SCRIPT, link);
      const [a, b] = [await fake({ version: "1.0.31" }), await fake({ version: "1.0.32" })];
      const { code, out } = await new Promise<{ code: number | null; out: string }>((done) => {
        const child = spawn(process.execPath, [link, "--chatgpt", a, "--claude", b], { cwd: ROOT });
        let text = "";
        child.stdout.on("data", (c) => (text += c));
        child.stderr.on("data", (c) => (text += c));
        child.on("close", (c) => done({ code: c, out: text }));
      });
      expect(code).toBe(1);
      expect(out).toContain("1.0.31");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the script's place in the repository", () => {
  it("is an npm script, and RELEASING.md says to run it after a hosted release", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["check:hosted"]).toBe("node scripts/check-hosted.mjs");
    expect(readFileSync(join(ROOT, "RELEASING.md"), "utf8")).toContain("npm run check:hosted");
  });

  it("defaults to the two production addresses the runbook names, and is not shipped in the npm package", () => {
    const src = readFileSync(SCRIPT, "utf8");
    for (const url of ["https://mcp.website-auditor.io", "https://claude-mcp.website-auditor.io"]) {
      expect(src).toContain(url);
      expect(readFileSync(join(ROOT, "RELEASING.md"), "utf8")).toContain(url);
    }
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { files: string[] };
    expect(pkg.files.some((f) => f.startsWith("scripts"))).toBe(false);
  });
});
