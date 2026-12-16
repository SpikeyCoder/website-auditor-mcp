import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PROMPT_SPECS } from "../src/mcp/prompts.js";
import { SERVED_TOOLS } from "../src/tools/registry.js";

/**
 * Drift guards over the Antigravity plugin (antigravity-plugin/), which nothing
 * here imports or runs. Google's own check is `agy plugin validate --strict`
 * (docs/ANTIGRAVITY-PLUGIN.md); CI has no agy, so this pins the parts of its
 * rules, and of the Marketplace's, that an edit could break unnoticed.
 *
 * The skills are the Codex plugin's, with one difference: this plugin signs in
 * to the hosted server, so there is no API key to speak of. SIGN_IN_WORDING is
 * that difference, whole. A skill changed in codex-plugin/ and not here fails.
 */
const root = join(__dirname, "..");
const plugin = join(root, "antigravity-plugin");
const read = (...path: string[]) => readFileSync(join(plugin, ...path), "utf8");

const manifest = JSON.parse(read("plugin.json"));
const servers = JSON.parse(read("mcp_config.json")).mcpServers;

const dirsIn = (path: string) =>
  readdirSync(path, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const skillDirs = dirsIn(join(plugin, "skills"));

/** The steps as `agy` 1.5.30 shows them. `/mcp` comes first: the owner found it far easier than `/plugin`. */
const SIGN_IN_STEPS = [
  "If the tool call is refused because the user has not signed in, start your reply",
  "with these steps, complete and in this order. Do not shorten them to \"open",
  "/plugin\": the sign-in option there is hidden until the plugin's row is opened.",
  "",
  "In the Antigravity CLI:",
  "",
  "1. Type `/mcp` and press Enter.",
  "2. Wait until **website-auditor_audit** says \"Auth Needed\", then press Enter on it.",
  "3. Press the right arrow until **Authenticate** is selected, then press Enter.",
  "4. Sign in to Website Auditor in the browser. If the CLI asks for a code, paste",
  "   the one the browser shows.",
  "",
  "In the Antigravity App: open Customizations > Installed and click Authenticate",
  "next to the Website Auditor server.",
].join("\n");

const SIGN_IN_WORDING: [codex: string, here: string][] = [
  // The real call comes first: the server's 401 to it is what makes Antigravity offer sign-in.
  [
    "If no API key is configured, call `get_sample_audit` instead so the user sees",
    SIGN_IN_STEPS + "\n\nThen call `get_sample_audit` so the user sees",
  ],
  // What signing in gives (the free audits, RELEASING.md), then the trial before any price: an early session quoted
  // the price and never mentioned the trial. No price here, as an installed copy would go on stating an old one.
  // `agy` closes the connection on that 401, so the sample can fail until a new session.
  [
    "what it would take to run it\nfor real.",
    [
      "what it would take to run it",
      "for real: signing in is free and includes 3 audits a month. Competitor comparisons,",
      "growth plans and weekly tracking need Pro, which starts with a 7-day free trial for",
      "eligible new customers: a payment method is needed to start, and nothing is charged",
      "until the trial ends. Say the trial first, then the price, which `get_sample_audit`",
      "returns as `price`.",
      "",
      "If `get_sample_audit` is refused too, that is the same refusal: Antigravity closes",
      "the connection after it. Do not say the sample needs an account. Say that",
      "`/see-sample-report` shows it without one in a new session.",
    ].join("\n"),
  ],
  ["for example.com — no API key, no setup.", "for example.com — no account, no setup."],
  ["runs without an API key configured.", "runs before the user has signed in."],
  ["no API key, no setup and no network, and returns", "no account and no setup, and returns"],
];

describe("antigravity-plugin manifest", () => {
  it("has every field the Marketplace requires", () => {
    expect(manifest.$schema).toBe("https://antigravity.google/schemas/v1/plugin.json");
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(manifest.displayName).toBe("Website Auditor");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.author.name).toBeTruthy();
    expect(manifest.suggestedPrompts.length).toBeGreaterThan(0);
    expect(manifest.suggestedPrompts.length).toBeLessThanOrEqual(3);
    expect(existsSync(join(plugin, "README.md"))).toBe(true);
  });

  it("description is the 120 to 160 characters Google recommends for a card", () => {
    expect(manifest.description.length).toBeGreaterThanOrEqual(120);
    expect(manifest.description.length).toBeLessThanOrEqual(160);
  });

  it("logo is bundled, square and drawn on its own plate", () => {
    expect(manifest.logo).toBe("assets/logo.svg");
    const svg = read(manifest.logo);
    const [, width, height] = /viewBox="0 0 (\d+) (\d+)"/.exec(svg) ?? [];
    expect(width).toBeDefined();
    expect(width).toBe(height);
    // The check mark is black: without the plate it disappears on a dark theme.
    expect(svg).toMatch(/<rect [^>]*fill="#fff"/);
  });

  it("links and license agree with the repo's", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(manifest.homepage).toBe(pkg.homepage);
    expect(manifest.license).toBe(pkg.license);
  });
});

describe("antigravity-plugin server", () => {
  it("is one hosted server, with no key to ask for and no secret in the file", () => {
    // A declared variable would leave the plugin disabled until it is filled
    // in, so the sample report would stop working on install.
    expect(servers).toEqual({ audit: { url: "https://agents-mcp.website-auditor.io/mcp" } });
  });
});

describe("antigravity-plugin tool names", () => {
  it("every served tool fits the 64 characters Antigravity allows, prefix included", () => {
    // Antigravity serves a plugin's tool as mcp_<plugin>_<server>_<tool> and
    // drops a longer name, which is why the server is not "website-auditor" too.
    for (const server of Object.keys(servers)) {
      const tooLong = SERVED_TOOLS.map((t) => `mcp_${manifest.name}_${server}_${t.name}`).filter((n) => n.length > 64);
      expect(tooLong).toEqual([]);
    }
  });
});

describe("antigravity-plugin skills", () => {
  it("map 1:1 onto the served MCP prompts", () => {
    expect(skillDirs).toEqual(PROMPT_SPECS.map((p) => p.name.replace(/_/g, "-")).sort());
  });

  it("are the Codex plugin's skills, reworded only where they speak of an API key", () => {
    expect(skillDirs).toEqual(dirsIn(join(root, "codex-plugin", "skills")));
    const used = new Set<string>();
    for (const dir of skillDirs) {
      let expected = readFileSync(join(root, "codex-plugin", "skills", dir, "SKILL.md"), "utf8");
      for (const [codex, here] of SIGN_IN_WORDING) {
        if (!expected.includes(codex)) continue;
        used.add(codex);
        expected = expected.replaceAll(codex, here);
      }
      const ours = read("skills", dir, "SKILL.md");
      expect(ours, dir).toBe(expected);
      expect(ours, dir).not.toMatch(/API key/i);
      expect(ours, dir).not.toMatch(/\$\d/);
    }
    expect(used.size, "every rewording is still needed").toBe(SIGN_IN_WORDING.length);
  });
});

describe("repo-level packaging", () => {
  it("the Claude Desktop bundle excludes the Antigravity packaging", () => {
    expect(readFileSync(join(root, ".mcpbignore"), "utf8")).toMatch(/^antigravity-plugin\/$/m);
  });
});
