/**
 * RELEASING.md's hosted deploy command: `gcloud run deploy --source .` deploys whatever folder it is run in, and a
 * deploy keeps the service's env, so run from another repository's folder it replaces the hosted server with that
 * repository's app, finishes normally, and leaves the tools answering 404. The runbook guards the command, says how
 * to tell, and says how to get back; this pins that, and that the guard passes in this repository.
 */
import { describe, it, expect, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

/** The check in front of the deploy: it passes only where package.json names this package. */
const PATTERN = '"name": "website-auditor-mcp"';
const GUARD = `grep -q '${PATTERN}' package.json`;
const DEPLOY = "gcloud run deploy website-auditor-mcp --source . --region us-central1";

describe("the hosted deploy in RELEASING.md", () => {
  const releasing = read("RELEASING.md");
  // The prose as it reads: the blockquote markers and the line breaks of its wrapping flattened.
  const prose = releasing.replace(/^> ?/gm, "").replace(/\s+/g, " ");

  it("is guarded, so it stops in any folder that is not this package: both services, wherever the runbooks give the command", () => {
    expect(releasing).toContain(`${GUARD} && ${DEPLOY}`);
    const claude = read("docs/CLAUDE-CONNECTOR.md");
    expect(claude).toContain(`${GUARD} && gcloud run deploy website-auditor-mcp-claude --source . --region us-central1`);
    // A command line is one that starts with gcloud (after a blockquote marker or indent): none is without the guard.
    const agents = read("docs/ANTIGRAVITY-PLUGIN.md");
    expect(agents).toContain(`${GUARD} && gcloud run deploy website-auditor-mcp-agents --source . --region us-central1`);
    for (const [file, text] of [["RELEASING.md", releasing], ["docs/CLAUDE-CONNECTOR.md", claude], ["docs/ANTIGRAVITY-PLUGIN.md", agents]] as const) {
      const bare = text.split("\n").map((l) => l.replace(/^[> ]+/, "")).filter((l) => l.startsWith("gcloud run deploy website-auditor-mcp"));
      expect(bare, file).toEqual([]);
    }
  });

  // The guard, run: a folder passes only if its package.json names this package exactly.
  const guardPasses = (dir: string): boolean => {
    try {
      execFileSync("sh", ["-c", GUARD], { cwd: dir, stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  const made: string[] = [];
  afterAll(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
  const folderNamed = (name: string | null): string => {
    const dir = mkdtempSync(join(tmpdir(), "guard-"));
    made.push(dir);
    if (name !== null) writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }, null, 2));
    return dir;
  };

  it("passes in this repository, and stops in another package's folder, a longer name, or no package at all", () => {
    expect(guardPasses(ROOT)).toBe(true);
    expect(guardPasses(folderNamed("website-auditor-mcp"))).toBe(true);
    for (const name of ["website-auditor-api", "website-auditor-mcp-claude", "other", null]) {
      expect(guardPasses(folderNamed(name)), String(name)).toBe(false);
    }
  });

  it("says to read the endpoint after a deploy, for both services, and what an answer from the wrong code looks like", () => {
    expect(releasing).toContain("https://mcp.website-auditor.io/health");
    expect(releasing).toContain("https://claude-mcp.website-auditor.io/health");
    expect(releasing).toContain('{"ok":true,"version"');
    expect(prose).toContain("Anything else means the wrong code is live");
    // Said once, where the guard is: no deploy, and no output or grep's error, is what it looks like when it stops.
    expect(prose).toContain("it deploys nothing, and prints nothing, or grep's error where there is no package.json");
    expect(prose).toContain("The Claude service is the same: the command with `website-auditor-mcp-claude` for the service name, guard included");
  });

  it("says how to go back, that a rollback pins the service, and that a wrong newest revision cannot be deleted directly", () => {
    expect(releasing).toContain("--to-revisions");
    expect(releasing).toContain("--to-latest");
    expect(prose).toContain("cannot be directly deleted");
    // The warning comes with the command that does the harm, not apart from it.
    const nearby = prose.slice(Math.max(0, prose.indexOf("--to-latest") - 300), prose.indexOf("--to-latest") + 300);
    expect(nearby).toContain("only once the newest revision is the right one");
  });
});
