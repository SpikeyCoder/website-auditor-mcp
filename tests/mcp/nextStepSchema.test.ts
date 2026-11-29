/**
 * What the published output schemas say about `next_step` (tools/list), per surface.
 *
 * The directory surfaces (isDirectoryChannel: the ChatGPT app, the Claude connector) forbid
 * promotion, and the portal shows each tool's schemas beside its description. So there the
 * published schema carries the offer's facts only: no `trial_ends` property (the reply never
 * sends one there), and no field description that tells the model what to do or names a
 * plan or trial. Local installs keep the full schema, `trial_ends` included.
 */
import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../../src/mcp/server.js";
import { NEXT_STEP_TOOLS } from "../../src/tools/nextStep.js";
import { makeDeps } from "../helpers.js";

async function listed(config: Parameters<typeof makeDeps>[0] extends infer T ? (T extends { config?: infer C } ? C : never) : never) {
  const server = createServer(makeDeps({ config }));
  const client = new Client({ name: "t", version: "0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}
const nextStepOf = (tools: Awaited<ReturnType<typeof listed>>, name: string) =>
  (tools.find((t) => t.name === name)!.outputSchema as { properties: Record<string, any> }).properties.next_step;

describe("next_step in the published output schemas", () => {
  it("a local install publishes it with trial_ends", async () => {
    const tools = await listed({});
    for (const name of NEXT_STEP_TOOLS) {
      const field = nextStepOf(tools, name);
      expect(field, name).toBeDefined();
      expect(Object.keys(field.properties), name).toContain("trial_ends");
    }
  });

  for (const [label, config] of [["the ChatGPT app", { upsellStyle: "info" as const }], ["the Claude connector", { toolCopy: "neutral" as const }]] as const) {
    it(`${label}: no trial_ends property, and no description naming a plan or trial or telling the model what to do`, async () => {
      const tools = await listed(config);
      for (const name of NEXT_STEP_TOOLS) {
        const field = nextStepOf(tools, name);
        expect(field, name).toBeDefined();
        expect(Object.keys(field.properties), name).not.toContain("trial_ends");
        const text = JSON.stringify(field);
        expect(text, name).not.toMatch(/trial|\bplan\b|\bpro\b|subscri|price|upgrade/i);
        const descriptions = Object.values(field.properties as Record<string, { description?: string }>).map((p) => p.description ?? "").concat(field.description ?? "");
        for (const d of descriptions) expect(d, name).not.toMatch(/\b(say|tell|relay|offer|must|should|after answering)\b/i);
        // The required properties are the ones the reply always carries there.
        expect(field.required ?? [], name).not.toContain("trial_ends");
      }
    });
  }
});

describe("the directory shape is made once per tool", () => {
  it("the same input shape gives the same object, so neutralShape's identity cache still holds", async () => {
    const { directoryShape } = await import("../../src/mcp/server.js");
    const { OUTPUT_SCHEMAS } = await import("../../src/tools/outputSchemas.js");
    const { neutralShape } = await import("../../src/tools/neutralSchemas.js");
    const run = OUTPUT_SCHEMAS.run_audit!;
    expect(directoryShape(run)).toBe(directoryShape(run));
    expect(neutralShape(directoryShape(run))).toBe(neutralShape(directoryShape(run)));
  });
});
