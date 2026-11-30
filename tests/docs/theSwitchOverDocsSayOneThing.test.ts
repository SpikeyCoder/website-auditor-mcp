/**
 * What the public docs tell a Claude user to do, pinned.
 *
 * The extension switch-over gives one set of steps (the owner's words) and one production address, and every
 * repository that says them pins the same words in its own tests. This repo's README is the one place here that says them, so this holds
 * the README to the same words and to the address the deployment runbook deploys, and holds the public texts
 * named below to two rules:
 *
 *   - nothing links the page at claude.com/connectors/website-auditor: until Anthropic approves the connector's
 *     listing that is still the OLD extension's page, and a link to it sends people back to the extension;
 *   - nothing states the retired $10 price (Pro is $49/month).
 */
import { describe, it, expect } from "vitest";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

/** The address the Claude box is deployed with: the runbook's WA_OAUTH_RESOURCE_URL. */
function deployedAddress(): string {
  const lines = read("docs/CLAUDE-CONNECTOR.md").split("\n");
  const start = lines.findIndex((l) => l.includes("gcloud run deploy website-auditor-mcp-claude"));
  const line = start < 0 ? undefined : lines.slice(start, start + 6).find((l) => l.includes('--set-env-vars "'));
  const found = line && /WA_OAUTH_RESOURCE_URL=(https:\/\/[^,\s"]+)/.exec(line);
  if (!found) throw new Error("docs/CLAUDE-CONNECTOR.md's Claude box deploy command names no WA_OAUTH_RESOURCE_URL");
  return found[1];
}

const STEPS = [
  'In Claude, go to Customize > Connectors, click + Add, then Add custom connector.',
  'Name it "Website Auditor" and paste this address: {{SERVER_URL}}. Click Continue.',
  "Leave the sign-in settings as Claude suggests, click Add, then sign in with the same email you use for Website Auditor.",
  'Ask Claude "How visible is my site to AI assistants?" to check it works, then remove the old extension.',
];
const NOTES =
  "On Claude's Free plan you can add only one custom connector. On Team and Enterprise plans an Owner adds it first under Organization settings > Connectors, then each member connects.";

describe("the README's steps for Claude", () => {
  const readme = read("README.md");

  it("are the owner's words, in order, with the address the Claude box is deployed with", () => {
    const address = deployedAddress();
    expect(address).toBe("https://claude-mcp.website-auditor.io/mcp");
    const at = STEPS.map((step, i) => {
      // The README writes the address as inline code, so the full stop after it is not part of it.
      const text = `${i + 1}. ${step.replace("{{SERVER_URL}}", `\`${address}\``)}`;
      expect(readme, `step ${i + 1}`).toContain(text);
      return readme.indexOf(text);
    });
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(readme).toContain(NOTES);
  });

  it("name only the deployed address", () => {
    const addresses = new Set(readme.match(/https:\/\/claude-mcp\.[a-z.-]+\/mcp/g));
    expect([...addresses]).toEqual([deployedAddress()]);
  });

  it("send extension users to the help page for the date, and state no date of their own", () => {
    expect(readme).toContain("https://website-auditor.io/claude-connector");
    const from = readme.indexOf("**Claude: add the connector.**");
    const to = readme.indexOf("**Claude Desktop** (`claude_desktop_config.json`)");
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThan(from);
    // A date written out: a year, or a capitalised month beside a day number, with or without an ordinal ("5th")
    // or an "of" (not "may" or "march" as words).
    const months = "January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec";
    const day = "\\d{1,2}(?:st|nd|rd|th)?";
    expect(readme.slice(from, to)).not.toMatch(
      new RegExp(`\\b20\\d\\d\\b|\\b(${months})\\s+${day}\\b|\\b${day}\\s+(?:of\\s+)?(${months})\\b|\\b\\d{1,2}/\\d{1,2}\\b|\\bQ[1-4]\\b`),
    );
  });
});

describe("the public texts", () => {
  /**
   * Every tracked text file, outside what is installed or tested: what the repo publishes. Listed once, when first
   * asked: from git, or, with no git to ask (a source tarball), by walking the tree.
   */
  const isPublishedText = (f: string) =>
    f && !f.startsWith("tests/") && f !== "package-lock.json" && !/\.(png|jpe?g|gif|ico|webp|mcpb|zip|tgz|gz|woff2?|ttf|pdf)$/i.test(f);
  const walk = (dir: string): string[] =>
    readdirSync(join(ROOT, dir || ".")).flatMap((name) => {
      // Not what git lists: installed or built trees at any depth, and the top-level tests.
      if (["node_modules", ".git", "dist"].includes(name) || (!dir && name === "tests")) return [];
      const rel = dir ? join(dir, name) : name;
      const stat = lstatSync(join(ROOT, rel)); // a symlink is not followed
      if (stat.isSymbolicLink()) return [];
      return stat.isDirectory() ? walk(rel) : [rel];
    });
  let listed: string[] | undefined;
  const published = (): string[] => {
    if (!listed) {
      let files: string[];
      try {
        files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\0");
        // A package unpacked inside some other repository lists nothing of its own: walk it instead.
        if (!files.includes("package.json")) files = walk("");
      } catch {
        files = walk("");
      }
      // Regular files only: a tracked symlink (to a directory, say) is not text to read.
      listed = files.filter(isPublishedText).filter((f) => existsSync(join(ROOT, f)) && lstatSync(join(ROOT, f)).isFile());
    }
    return listed;
  };
  const sources = (): string[] => published().filter((f) => f.startsWith("src/"));
  // What a person reads as an offer: the README, the manifests, the plugin packs and the source's own copy.
  // (The runbook and release notes may name the old price as history, so they are not in this set.)
  const offerTexts = (): string[] => published().filter((f) => ["README.md", "manifest.json", "server.json", "package.json"].includes(f)
    || f.startsWith("src/") || f.startsWith("codex-plugin/") || f.startsWith("cursor-plugin/")
    || f.startsWith(".cursor-plugin/") || f.startsWith(".agents/"));

  // The approved listing's address, once Anthropic approves it: set it here, on purpose, and the docs may link it.
  // Until then no page on claude.com/connectors or claude.ai/directory/connectors may be linked: the old
  // extension's page is among them, and a link to it sends people back to the extension.
  const APPROVED_LISTING: string | null = null;
  it("never link a connectors page on claude.com or claude.ai, which is still the old extension's, anywhere the repo publishes", () => {
    expect(published()).toContain("README.md");
    expect(published()).toContain("docs/CLAUDE-CONNECTOR.md");
    for (const file of published()) {
      const text = APPROVED_LISTING ? read(file).split(APPROVED_LISTING).join("") : read(file);
      expect(text, file).not.toMatch(/claude\.(com|ai)\/(directory\/)?connectors?(?![A-Za-z0-9-])/);
    }
  });

  // Literal only: the retired price written as "$10" (not "$10,000" or "$10.50"). A re-wording such as "10 USD"
  // would need a person's eye.
  it("do not state the retired $10 price where a person reads an offer", () => {
    for (const file of offerTexts()) {
      expect(read(file), file).not.toMatch(/\$10(?![\d,]|\.\d)/);
    }
  });

  // A narrow guard (two phrasings that send a person to a directory); the neutral-copy tests cover the rest.
  it("no source tells people to find the connector in a directory or to add it to Claude from one", () => {
    for (const file of sources()) {
      expect(read(file), file).not.toMatch(/find it in the (claude )?(connector )?directory|add to claude(?:'s)? (connector )?directory/i);
    }
  });
});
