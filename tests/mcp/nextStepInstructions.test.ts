/**
 * The server instructions' paragraph about `next_step` (src/mcp/instructions.ts).
 *
 * It says what the field is and the order of things: the user's question first,
 * the offer after it in one sentence, and the tools it names (track_site,
 * compare_competitors) only if the user says yes. It states no money: both
 * directories reject promotion, and the field only ever appears for a member.
 * On the Claude connector (neutral copy) it is described, not directed, because
 * Anthropic's review rejects instructions that tell Claude to call a tool; on the
 * ChatGPT app (info style) too, because OpenAI's plugin guidelines forbid inserting
 * content the user did not ask for and promoting upgrades (3.3a, 5.1).
 */
import { describe, it, expect } from "vitest";
import { buildInstructions } from "../../src/mcp/instructions.js";

const SIGNUP = "https://api.website-auditor.io/admin_portal/?source=mcp";
const paragraphs = (text: string) => text.split("\n\n");
const nextStepParagraph = (text: string) => paragraphs(text).find((p) => p.startsWith("NEXT STEP."));

const variants: Array<[string, string]> = [
  ["a local install (link style, full copy)", buildInstructions(SIGNUP)],
  ["the ChatGPT app (info style)", buildInstructions(SIGNUP, "info", "http", true)],
  ["the Claude connector (neutral copy)", buildInstructions(SIGNUP, "link", "http", true, "neutral")],
];

describe("the next_step paragraph", () => {
  for (const [label, text] of variants) {
    it(`${label}: names the field, the question first, and the tools only on a yes`, () => {
      const p = nextStepParagraph(text);
      expect(p, "a NEXT STEP paragraph").toBeDefined();
      expect(p).toContain("`next_step`");
      expect(p).toContain("track_site");
      expect(p).toContain("compare_competitors");
      expect(p).toMatch(/question/i);
      expect(p).toMatch(/one sentence/i);
    });

    it(`${label}: states no money, plan or trial`, () => {
      expect(nextStepParagraph(text)).not.toMatch(/\$|price|trial|plan\b|subscri|upgrade|\bpro\b|payment/i);
    });

    it(`${label}: sits with the other facts about the member's own sites, before the billing paragraph`, () => {
      const parts = paragraphs(text);
      const at = parts.findIndex((p) => p.startsWith("NEXT STEP."));
      expect(at).toBeGreaterThan(parts.findIndex((p) => p.startsWith("TRACKED SITES.")));
      expect(at).toBeLessThan(parts.findIndex((p) => /Auditing real domains needs/.test(p)));
    });
  }

  it("a local install is told the order, and to call the tools only if the user says yes", () => {
    const p = nextStepParagraph(variants[0]![1])!;
    expect(p).toMatch(/answer the user's question first/i);
    expect(p).toMatch(/only if the user says yes/i);
    expect(p).toMatch(/drop it/i);
  });

  it("the ChatGPT app and the Claude connector are told what it is, not what to do, and that the tools run only when asked for", () => {
    for (const [label, text] of variants.slice(1)) {
      const p = nextStepParagraph(text)!;
      expect(p, label).toMatch(/only when the user asks/i);
      // Described: no instruction to call a tool and no imperative aimed at the model.
      expect(p, label).not.toMatch(/\b(call|offer|raise|mention|tell|say)\b(?! the user)/i);
    }
  });
});
