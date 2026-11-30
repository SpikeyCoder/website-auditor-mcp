/**
 * The server instructions' paragraph about a PRO_REQUIRED reply's `offer` (src/mcp/instructions.ts).
 *
 * It says what the field is and the order of things: the user's question first (what can be
 * answered without the blocked tool), then the offer's summary with its link, in a sentence or two,
 * the link kept as a link, and the blocked tool called again once the user's plan includes it.
 *
 * What it may say differs by surface, as the reply does (tools/upgradeOffer.ts): ChatGPT's (info
 * style) describes the field, explaining the plan and linking where plans are described, with no
 * price or trial (OpenAI's plugin guidelines 3.3a, 5.1); a link-style server's tells the model to give the offer; the
 * Claude connector's (neutral copy) describes it, because Anthropic's review rejects instructions
 * that tell Claude to promote a product or to call a tool the user did not ask for.
 */
import { describe, it, expect } from "vitest";
import { buildInstructions } from "../../src/mcp/instructions.js";

const SIGNUP = "https://api.website-auditor.io/admin_portal/?source=mcp";
const paragraphs = (text: string) => text.split("\n\n");
const offerParagraph = (text: string) => paragraphs(text).find((p) => p.startsWith("PRO_REQUIRED OFFER."));

const local = buildInstructions(SIGNUP);
const chatgpt = buildInstructions(SIGNUP, "info", "http", true);
const claude = buildInstructions(SIGNUP, "link", "http", true, "neutral");
const variants: Array<[string, string]> = [
  ["a local install (link style, full copy)", local],
  ["the ChatGPT app (info style)", chatgpt],
  ["the Claude connector (neutral copy)", claude],
];

describe("the offer paragraph", () => {
  for (const [label, text] of variants) {
    it(`${label}: names the field and its summary and link, and the order: the question first, then the offer in a sentence or two, the link kept`, () => {
      const p = offerParagraph(text);
      expect(p, "a PRO_REQUIRED OFFER paragraph").toBeDefined();
      expect(p).toContain("`offer`");
      expect(p).toContain("`offer.summary`");
      expect(p).toContain("`offer.upgrade_url`");
      expect(p).toMatch(/answer what you can|what the user asked/i);
      expect(p).toMatch(/one or two sentences|a sentence or two/i);
      expect(p).toMatch(/as a link|the link/i);
    });

    it(`${label}: follows the paragraph that says how PRO_REQUIRED is answered`, () => {
      const parts = paragraphs(text);
      const at = parts.findIndex((p) => p.startsWith("PRO_REQUIRED OFFER."));
      expect(at).toBeGreaterThan(parts.findIndex((p) => /When a tool returns (AUTH_REQUIRED or )?PRO_REQUIRED|When a tool returns AUTH_REQUIRED/.test(p)));
    });
  }

  it("a link-style server is told to give the summary with the link, not to paraphrase the link away, and to call the tool again once the user has subscribed", () => {
    const p = offerParagraph(local)!;
    expect(p).toMatch(/give `offer\.summary`/i);
    expect(p).toMatch(/do not paraphrase the link away/i);
    expect(p).toMatch(/subscribed/i);
    expect(p).toMatch(/call the blocked tool again/i);
  });

  it("the ChatGPT app is told it is an explanation of the user's plan, with plans described at the link, and no price, trial or urging", () => {
    const p = offerParagraph(chatgpt)!;
    expect(p).toMatch(/where plans are described/i);
    expect(p).toMatch(/not a pitch/i);
    expect(p).toMatch(/no price and no trial/i);
    // (Without the field names: `offer.upgrade_url` is one.)
    expect(p.replace(/`[^`]*`/g, "").replace(/no price and no trial/i, "")).not.toMatch(/\$|\/month|subscrib|upgrade|checkout|discount|free trial|card/i);
    expect(p).toMatch(/plan now includes it/i);
    // Described, as on the Claude connector (OpenAI 3.3a, 5.1): no imperative aimed at the model.
    expect(p).not.toMatch(/\b(say what|answer what you can|call the blocked tool|do not urge)\b/i);
  });

  it("the Claude connector is told what the field is, not what to do: no instruction to promote, and the tool again only on the user's word", () => {
    const p = offerParagraph(claude)!;
    expect(p).toMatch(/may carry `offer`/);
    expect(p).toMatch(/can be called again/i);
    expect(p).not.toMatch(/\bgive `offer\.summary`|\bmust\b|\bshould\b/i);
  });

  it("every surface keeps the monthly cap's own message the whole answer", () => {
    const withFree = buildInstructions(SIGNUP, "link", "http", true, "neutral", true);
    expect(withFree).toMatch(/free_audit_limit/);
    expect(offerParagraph(withFree)).toBeDefined();
  });
});
