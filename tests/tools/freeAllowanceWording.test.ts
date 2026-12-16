/**
 * Where free audits exist, nothing says an audit "needs a subscription".
 *
 * ChatGPT's and Claude's hosted services give a connected account without a plan
 * FREE_MONTHLY_AUDITS audits a UTC month (WA_FREE_AUDITS, config.freeAudits). Several surfaces still
 * said the opposite there: the sample audit's note and the get_sample_audit and audit tools'
 * descriptions ("needs a subscription"), the server instructions' billing paragraph and their
 * first-connection clause, and the AUTH_REQUIRED and check_upgrade_status replies a visitor with
 * nothing connected gets. A model reads these before it decides whether to run an audit at all.
 *
 * The allowance is said only where it is true: a server without the flag (npm, stdio, the Claude
 * desktop extension, any pasted key) has no free audits, because website-auditor-api grants them to
 * an OAuth connection made through ChatGPT or Claude and to no other key or client. Those surfaces
 * keep their wording, pinned below, so the fix cannot spread a claim that is false there. So does
 * check_upgrade_status for an account the API did not mark: this server refuses it an audit.
 *
 * What each directory lets the words say follows upgradeOffer.ts: ChatGPT (info style, OpenAI's
 * plugin guidelines 5.1) says what the free audits leave out and never names Pro, a price or a
 * trial; the Claude connector (link style, neutral copy) says "Pro adds weekly tracking of a site
 * and more" in its answers and "need a Website Auditor subscription" in its reviewed copy.
 * tests/tools/offerParity.test.ts pins that both say the same allowance.
 */
import { describe, it, expect, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkUpgradeStatus } from "../../src/tools/checkUpgradeStatus.js";
import { getSampleAudit } from "../../src/tools/sampleAudit.js";
import { gateKeyedTool, FREE_AUDITS_CLAUSE, FREE_MONTHLY_AUDITS, type ToolDeps } from "../../src/tools/context.js";
import { SERVED_TOOLS, descriptionFor } from "../../src/tools/registry.js";
import { buildInstructions } from "../../src/mcp/instructions.js";
import { PRICE, trialTerms } from "../../src/tools/upgrade.js";
import { makeDeps, fixedResolution } from "../helpers.js";
import { CHATGPT_BANNED, NEEDS_A_PLAN } from "../fixtures/planClaims.js";
import type { WaConfig } from "../../src/config.js";

const CLAUSE = `${FREE_MONTHLY_AUDITS} audits a month are free`;
const REST = "weekly tracking of a site and more";
/** Who has the free audits: an account connected through the assistant the service is for, not Cursor, Codex or a CLI on the same URL. */
const AUD_CHATGPT = "an account connected through ChatGPT that has no plan";
const AUD_CLAUDE = "an account connected through Claude that has no plan";
const CHATGPT_SAYS = `${CLAUSE} on ${AUD_CHATGPT}; ${REST} are not included in the free audits`;
/** The Claude connector's answers (the status reply, the sample's note, the first connection): what Pro adds. */
const CLAUDE_SAYS = `${CLAUSE} on ${AUD_CLAUDE}; Pro adds ${REST}`;
/** Its descriptions and instructions, which its review reads: the idiom they already use, what needs a subscription. */
const CLAUDE_COPY_SAYS = `${CLAUSE} on ${AUD_CLAUDE}; ${REST} need a Website Auditor subscription`;
const INFO_URL = "https://website-auditor.io";
const PORTAL = "https://api.website-auditor.io/admin_portal/";
const OAUTH = { oauthIssuer: "https://api.website-auditor.io", oauthResourceUrl: "https://mcp.website-auditor.io/mcp" };

const CHATGPT: Partial<WaConfig> = { upsellStyle: "info", upsellInfoUrl: INFO_URL, ...OAUTH };
const CLAUDE: Partial<WaConfig> = { upsellStyle: "link", toolCopy: "neutral", linkChannel: "claude", ...OAUTH };
const SURFACES = [["ChatGPT", CHATGPT], ["Claude connector", CLAUDE]] as const;
const SAYS = (config: Partial<WaConfig>) => (config.upsellStyle === "info" ? CHATGPT_SAYS : CLAUDE_SAYS);
const COPY_SAYS = (config: Partial<WaConfig>) => (config.upsellStyle === "info" ? CHATGPT_SAYS : CLAUDE_COPY_SAYS);

const ELIGIBLE = { site: null, competitor: null, trial_eligible: true, trial_charge_date: "2026-12-07", free_audits_left: null, free_audits_reset: null };

/** An account without a plan, connected through the assistant, that the API did NOT mark for free audits (or could not say). */
function statusDeps(config: Partial<WaConfig>, over: { flag?: boolean; status?: string; authVia?: ToolDeps["authVia"]; apiKey?: string | undefined } = {}): ToolDeps {
  const base = makeDeps({
    config: { ...config, freeAudits: over.flag ?? true, ...("apiKey" in over ? { apiKey: over.apiKey } : {}) },
    subscriptions: fixedResolution({ tier: "free", verified: true }),
    client: {
      getSubscription: vi.fn(async () => ({ tier: "free" as const, status: over.status ?? "none" })),
      getUpgradeOffer: vi.fn(async () => ({ offer: ELIGIBLE })),
    } as never,
  });
  return { ...base, transport: "http", authVia: "authVia" in over ? over.authVia : "oauth" };
}
async function status(deps: ToolDeps): Promise<string> {
  const res = await checkUpgradeStatus({}, deps);
  if (!res.ok) throw new Error(`unexpected error: ${res.error.message}`);
  return res.data.message;
}
const words = (message: string) => message.replace(/https?:\S+/g, "");

describe("check_upgrade_status where free audits exist", () => {
  // What it does NOT change, and why (decided with the allowance wording): an account the API marks is answered by the
  // free-audit branch, a lapsed subscriber included ("Plan not active (status: canceled), but this account can run
  // run_audit ...", tests/tools/freeAudits.test.ts), so "audits are locked" is only ever said to an account the API did
  // not mark, and this server's own gate refuses an audit to that account (as the API does a pasted key or a connection
  // made through another client). For it "locked" is true, and the allowance would promise what run_audit then refuses.
  for (const [label, config] of SURFACES) {
    for (const [what, sub] of [["never subscribed", "none"], ["lapsed", "canceled"]] as const) {
      it(`${label}, ${what}, an account the API did not mark: still locked, and run_audit does refuse it`, async () => {
        const deps = statusDeps(config, { status: sub });
        const message = await status(deps);
        expect(message).toMatch(/audits and every other tool are locked, except get_recommendations/);
        expect(message).not.toContain(CLAUSE);
        // The refusal is real: the same account, asked to audit, is refused before any API call.
        const { runAudit } = await import("../../src/tools/runAudit.js");
        const res = await runAudit({ domain: "acme.com" }, deps);
        expect(!res.ok && res.error.code).toBe("PRO_REQUIRED");
      });
    }
  }

  it("with no connection at all, it says what a connected account has", async () => {
    for (const [label, config] of SURFACES) {
      const message = await status(statusDeps(config, { apiKey: undefined, authVia: undefined }));
      expect(message, label).toContain(SAYS(config));
      expect(message, label).not.toMatch(NEEDS_A_PLAN);
      expect(message, label).toContain("there is no key to paste");
      // The link says what it is for, on both: where plans are described.
      expect(message, label).toMatch(/Plans are described at https:\/\/\S+ \./);
    }
  });

  it("is unchanged where there are no free audits: no flag, or a pasted key", async () => {
    for (const [label, config] of SURFACES) {
      for (const deps of [statusDeps(config, { flag: false, status: "canceled" }), statusDeps(config, { authVia: "key", status: "canceled" })]) {
        const message = await status(deps);
        expect(message, label).toMatch(/audits and every other tool are locked, except get_recommendations/);
        expect(message, label).not.toContain(CLAUSE);
      }
    }
    const noConnection = await status(statusDeps(CHATGPT, { flag: false, apiKey: undefined, authVia: undefined }));
    expect(noConnection).toContain("Audits also need a Website Auditor plan on the connected account.");
    const claudeNoConnection = await status(statusDeps(CLAUDE, { flag: false, apiKey: undefined, authVia: undefined }));
    expect(claudeNoConnection).toContain("Audits also need an active subscription on the connected account");
  });
});

describe("the sample audit's note where free audits exist", () => {
  function sampleDeps(config: Partial<WaConfig>, over: { flag?: boolean; authVia?: ToolDeps["authVia"]; apiKey?: string } = {}): ToolDeps {
    const base = makeDeps({ config: { ...config, freeAudits: over.flag ?? true, apiKey: over.apiKey } });
    return { ...base, transport: "http", authVia: over.authVia };
  }
  const note = async (deps: ToolDeps) => {
    const res = await getSampleAudit({}, deps);
    if (!res.ok) throw new Error("unexpected error");
    return res.data.note;
  };

  for (const [label, config] of SURFACES) {
    it(`${label}: says the allowance and what the free audits leave out, not that a real audit needs a plan`, async () => {
      for (const apiKey of [undefined, "wa_connected"]) {
        const text = await note(sampleDeps(config, { apiKey, authVia: apiKey ? "oauth" : undefined }));
        // The Claude connector's answer states the trial and the price, after the plan they are of.
        const says = config.upsellStyle === "info" ? CHATGPT_SAYS : `${CLAUSE} on ${AUD_CLAUDE}; Pro (${trialTerms()}) adds ${REST}`;
        expect(text).toContain(`To audit a real domain, use a connected Website Auditor account: ${says}.`);
        expect(text).not.toMatch(NEEDS_A_PLAN);
        expect(text).toContain("fixed sample data for example.com");
      }
    });
  }

  it("ChatGPT: nothing that sells, and where plans are described", async () => {
    const text = await note(sampleDeps(CHATGPT));
    expect(words(text)).not.toMatch(CHATGPT_BANNED);
    // With a space before the stop, so the link stays a token of its own (it carries `?source=mcp`).
    expect(text).toContain(`Plans are described at ${INFO_URL}/?source=mcp .`);
  });

  it("the Claude connector keeps its price, with the trial before it, and both are Pro's", async () => {
    expect(await note(sampleDeps(CLAUDE))).toContain(`; Pro (${trialTerms()}) adds ${REST}.`);
  });

  it("keeps the sign-in sentence for a caller with nothing connected, and none for a member", async () => {
    expect(await note(sampleDeps(CHATGPT))).toContain("Connect (or reconnect) your account when your app offers to — there is no key to paste.");
    expect(await note(sampleDeps(CHATGPT, { apiKey: "wa_connected", authVia: "oauth" }))).not.toMatch(/Connect \(or reconnect\)/);
  });

  it("is unchanged where there are no free audits: no flag, or a pasted key", async () => {
    expect(await note(sampleDeps(CHATGPT, { flag: false }))).toContain("To audit a real domain you need a Website Auditor plan on a connected account.");
    expect(await note(sampleDeps(CLAUDE, { flag: false }))).toContain(`To audit a real domain you need a Website Auditor subscription on a connected account (${trialTerms()}).`);
    expect(await note(sampleDeps(CHATGPT, { apiKey: "wa_pasted", authVia: "key" }))).toContain("you need a Website Auditor plan and an API key");
    expect(await note(sampleDeps(CLAUDE, { apiKey: "wa_pasted", authVia: "key" }))).toContain(`you need a Website Auditor subscription and an API key (${trialTerms()}).`);
  });
});

describe("the server instructions where free audits exist", () => {
  const build = (config: Partial<WaConfig>, flag = true) =>
    buildInstructions(config.upsellStyle === "info" ? INFO_URL : PORTAL, config.upsellStyle, "http", true, config.toolCopy ?? "full", flag);
  const paragraphs = (text: string) => text.split("\n\n");

  for (const [label, config] of SURFACES) {
    it(`${label}: the billing paragraph says the allowance, not that auditing needs a plan`, () => {
      const billing = paragraphs(build(config)).find((p) => p.startsWith(CLAUSE))!;
      expect(billing, "billing paragraph").toBeDefined();
      expect(billing).toContain(COPY_SAYS(config));
      expect(billing).toContain("check_upgrade_status reports the connected account's own standing.");
      expect(build(config)).not.toMatch(/Auditing real domains needs/);
      expect(build(config)).not.toMatch(/audits need a Website Auditor plan/);
    });

    it(`${label}: a first connection is told the allowance`, () => {
      const text = build(config);
      const from = text.indexOf('details.connection "not_connected"');
      const clause = text.slice(from, text.indexOf('details.connection "expired"', from));
      expect(clause).toContain(`state the allowance (${COPY_SAYS(config)})`);
      expect(clause).not.toMatch(/audits need/);
    });
  }

  it("ChatGPT: no Pro, price, trial or urging in what it adds", () => {
    const text = build(CHATGPT);
    const billing = paragraphs(text).find((p) => p.startsWith(CLAUSE))!;
    // (Not the tool's own name, check_upgrade_status.)
    expect(billing.replace("check_upgrade_status", "")).not.toMatch(CHATGPT_BANNED);
    // Every clause the flag rewrites in the error guidance: the first connection's, and the PRO_REQUIRED one that now
    // says the tool is not in the plan. Each states, as it did, that it says no price, trial or urging.
    const from = text.indexOf('details.connection "not_connected"');
    const connect = text.slice(from, text.indexOf("But if the user says they already connected", from));
    const proFrom = text.indexOf("When a tool returns PRO_REQUIRED the account IS connected");
    const pro = text.slice(proFrom, text.indexOf("\n\n", proFrom));
    expect(proFrom).toBeGreaterThan(-1);
    expect(pro).toContain("say that the tool is not in the account's current plan");
    for (const clause of [connect, pro]) {
      expect(clause).toContain("no price, no trial, and no urging to subscribe");
      expect(clause.replace("no price, no trial, and no urging to subscribe", "").replace(/do not quote a price for it( either)?/g, "")).not.toMatch(CHATGPT_BANNED);
    }
  });

  it("the Claude connector states no price or trial in its billing paragraph", () => {
    const billing = paragraphs(build(CLAUDE)).find((p) => p.startsWith(CLAUSE))!;
    expect(billing).not.toMatch(/\$\d|7-day|payment method/);
  });

  it("the FREE AUDITS paragraph does not point at a plan sentence or a requirement that is no longer there", () => {
    for (const [label, config] of SURFACES) {
      const added = build(config).slice(build(config).indexOf("FREE AUDITS."));
      expect(added, label).toContain("run_audit's own answer");
      expect(added, label).not.toMatch(/plan sentence|descriptions say they require|do not settle/);
    }
  });

  it("is unchanged where there are no free audits", () => {
    for (const [, config] of SURFACES) {
      const off = build(config, false);
      expect(off).toMatch(/Auditing real domains needs a Website Auditor (plan|subscription)/);
      expect(off).not.toContain(CLAUSE);
    }
  });
});

describe("tool descriptions where free audits exist", () => {
  const spec = (name: string) => SERVED_TOOLS.find((t) => t.name === name)!;
  const described = (name: string, config: Partial<WaConfig>, flag = true) =>
    descriptionFor(spec(name), config.upsellStyle ?? "link", config.toolCopy ?? "full", flag);

  for (const [label, config] of SURFACES) {
    it(`${label}: the audit tools say the allowance, and none says it requires a plan`, () => {
      for (const name of ["run_audit", "get_ai_visibility", "get_report"]) {
        expect(described(name, config), `${label} ${name}`).not.toMatch(/Requires a Website Auditor/);
        expect(described(name, config), `${label} ${name}`).toContain("Works on a connected Website Auditor account");
      }
      for (const name of ["run_audit", "get_ai_visibility"]) {
        expect(described(name, config), `${label} ${name}`).toContain(CLAUSE);
      }
      // A report is read, not run: it does not state an allowance of audits, and says what an account with free audits can read.
      expect(described("get_report", config)).not.toContain(CLAUSE);
      expect(described("get_report", config)).toContain("An account with free audits can read the report of an audit it ran");
      // The Claude connector's descriptions say the caveat a free audit has, as ChatGPT's "depends on the account's plan" does.
      if (config.toolCopy === "neutral") {
        for (const name of ["run_audit", "get_ai_visibility"]) expect(described(name, config), name).toContain("may check fewer AI engines than a full audit");
        expect(described("get_report", config)).not.toContain("fewer AI engines");
      }
    });

    it(`${label}: get_sample_audit says what a real audit has, not that it needs a plan`, () => {
      // The phrase the flagged edit replaces is still in the base description: were it reworded, the edit would find
      // nothing and say nothing, and only the outcome below would show it.
      expect(spec("get_sample_audit").description).toContain(" — auditing a real domain needs a subscription.");
      const text = described("get_sample_audit", config);
      expect(text).toContain(`For a real audit, ${COPY_SAYS(config)}.`);
      expect(text).not.toMatch(NEEDS_A_PLAN);
      expect(text).toContain("always describes example.com, never the user's own site");
    });

    it(`${label}: a tool that really needs the plan still says so`, () => {
      for (const name of ["track_site", "compare_competitors", "get_gtm_plan"]) {
        expect(described(name, config), `${label} ${name}`).toMatch(/Requires a Website Auditor (plan|subscription)/);
      }
    });

    it(`${label}: without the flag the descriptions say what they always did`, () => {
      const plain = (name: string) => descriptionFor(spec(name), config.upsellStyle ?? "link", config.toolCopy ?? "full", false);
      // Literal tails, as they stood before the allowance wording: the flag-off call is the same call as the default,
      // so comparing the two would pass whatever they said.
      const info = config.upsellStyle === "info";
      expect(plain("get_sample_audit")).toMatch(info ? / — auditing a real domain needs a Website Auditor plan\.$/ : / — auditing a real domain needs a subscription\.$/);
      for (const name of ["run_audit", "get_ai_visibility", "get_report"]) {
        expect(plain(name), name).toMatch(info
          ? / Requires a Website Auditor plan — if the user doesn't have one, call get_sample_audit first to show them the exact output format, free and with no account\.$/
          : / Requires a Website Auditor subscription\.$/);
        expect(plain(name), name).not.toContain(CLAUSE);
      }
    });
  }

  it("ChatGPT: a flagged description differs from the plain one and carries no Pro, price, trial or subscription", () => {
    for (const name of ["run_audit", "get_ai_visibility", "get_report", "get_sample_audit"]) {
      expect(described(name, CHATGPT), name).not.toBe(described(name, CHATGPT, false));
      expect(described(name, CHATGPT), name).not.toMatch(/\$\s?\d|trial|upgrade|subscri|\bpro\b/i);
    }
  });
});

describe("the first-connection AUTH_REQUIRED where free audits exist", () => {
  const notConnected = async (config: Partial<WaConfig>, flag = true) => {
    const deps = { ...statusDeps(config, { flag, apiKey: undefined, authVia: undefined }), subscriptions: fixedResolution({ tier: "none", verified: true }) };
    const res = await gateKeyedTool(deps);
    if (!res || res.ok) throw new Error("expected AUTH_REQUIRED");
    return res.error.message;
  };

  it("says what a connected account has, on both surfaces", async () => {
    expect(await notConnected(CHATGPT)).toContain(`${CHATGPT_SAYS}. Plans are described at`);
    const claude = await notConnected(CLAUDE);
    // The price and the trial are Pro's, said after its name.
    expect(claude).toContain(`${CLAUSE} on ${AUD_CLAUDE}; Pro (7-day free trial for eligible new customers, then ${PRICE}`);
    expect(claude).toContain(`no charge until the trial ends) adds ${REST}. Plans are described at https://`);
    for (const message of [await notConnected(CHATGPT), claude]) {
      expect(message).not.toMatch(NEEDS_A_PLAN);
      expect(message).toContain("Connect one when prompted — there is no key to paste.");
    }
  });

  it("ChatGPT's carries nothing that sells", async () => {
    expect(words(await notConnected(CHATGPT))).not.toMatch(CHATGPT_BANNED);
  });

  it("is unchanged without the flag", async () => {
    expect(await notConnected(CHATGPT, false)).toContain("Audits also need a Website Auditor plan on the connected account.");
    expect(await notConnected(CLAUDE, false)).toContain("Audits also require an active subscription on the connected account");
  });
});

describe("the allowance is typed once", () => {
  it("the clause is plural, so the allowance stays above one audit", () => {
    // FREE_AUDITS_CLAUSE reads "N audits a month are free": at 1 it would say "1 audits a month are free".
    expect(FREE_MONTHLY_AUDITS).toBeGreaterThan(1);
    expect(CLAUSE).toBe(FREE_AUDITS_CLAUSE);
  });

  it("every place the docs say how many audits a month are free says FREE_MONTHLY_AUDITS", () => {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const files = ["README.md", "RELEASING.md", ...readdirSync(join(root, "docs")).filter((f) => f.endsWith(".md")).map((f) => join("docs", f))];
    const said = files.flatMap((f) => [...readFileSync(join(root, f), "utf8").matchAll(/\b(\d+) audits a month are free/g)].map((m) => [f, Number(m[1])] as const));
    // (The README, RELEASING.md and the connector's listing text each say it.)
    expect(said.length).toBeGreaterThanOrEqual(3);
    expect(said.filter(([, n]) => n !== FREE_MONTHLY_AUDITS)).toEqual([]);
  });

  it("no source file spells the number of free audits out: FREE_MONTHLY_AUDITS says it", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : f.endsWith(".ts") ? [join(dir, f)] : []));
    const spelled = /\b\d+ (free )?audits? (a|per|each) month|\b\d+ free audits\b/i;
    // From this file, not the working directory, and never an empty walk that passes for nothing.
    const files = walk(fileURLToPath(new URL("../../src", import.meta.url)));
    expect(files.length).toBeGreaterThan(30);
    const offenders = files
      .filter((f) => readFileSync(f, "utf8").split("\n").some((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && spelled.test(l)));
    expect(offenders).toEqual([]);
  });
});
