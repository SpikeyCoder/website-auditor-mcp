/**
 * MCP server wiring. Registers the Phase-0 tools with their verbatim metadata
 * and dispatches each call through the tool functions, formatting the normalized
 * ToolResult as an MCP CallToolResult (with `isError` on failures so agents can
 * react). Adding P1 tools is a matter of extending the dispatch map.
 */
import type { ZodRawShape } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { EFFECTS, SERVED_TOOLS, descriptionFor, titleFor, type ToolSpec } from "../tools/registry.js";
import { neutralShape } from "../tools/neutralSchemas.js";
import { nextStepDirectoryField } from "../tools/outputSchemas.js";
import { withUpgradeOffer } from "../tools/upgradeOffer.js";
import { isDirectoryChannel } from "../config.js";
import type { ToolResult } from "../tools/context.js";
import type { ToolDeps } from "../tools/context.js";
import { getAiVisibility } from "../tools/getAiVisibility.js";
import { runAudit } from "../tools/runAudit.js";
import { getChanges } from "../tools/getChanges.js";
import { compareCompetitors } from "../tools/compareCompetitors.js";
import { trackSite } from "../tools/trackSite.js";
import { untrackSite } from "../tools/untrackSite.js";
import { listTrackedSites } from "../tools/listTrackedSites.js";
import { getMonitoringStatus } from "../tools/getMonitoringStatus.js";
import { getBenchmark } from "../tools/getBenchmark.js";
import { getRecommendations } from "../tools/getRecommendations.js";
import { getGtmPlan } from "../tools/getGtmPlan.js";
import { generateSchema } from "../tools/generateSchema.js";
import { getReport } from "../tools/getReport.js";
import { checkUpgradeStatus } from "../tools/checkUpgradeStatus.js";
import { getSampleAudit } from "../tools/sampleAudit.js";
import { listFixes } from "../tools/listFixes.js";
import { getFixFacts } from "../tools/getFixFacts.js";
import { getFix } from "../tools/getFix.js";
import { confirmFacts } from "../tools/confirmFacts.js";
import { checkFix } from "../tools/checkFix.js";
import type { FactsSeen } from "../api/types.js";
import { upgradeLink } from "../tools/upgrade.js";
import { oauthEnabled, securitySchemesFor } from "../auth/oauth.js";
import { buildInstructions } from "./instructions.js";
import { PROMPT_SPECS } from "./prompts.js";
import { classifyAgentOrigin, type ClientInfo, type EventSink, type McpEvent } from "../telemetry/events.js";

export const SERVER_NAME = "website-auditor";
// Imported AND re-exported: line ~99 needs a local binding for the server's
// own `initialize` response, and every existing
// `import { SERVER_VERSION } from "../mcp/server.js"` must keep resolving.
// The constant itself lives in src/version.ts so api/client.ts can stamp it on
// requests without importing this module and closing a cycle.
import { SERVER_VERSION } from "../version.js";
export { SERVER_VERSION };

// Dispatch by tool name. Each handler receives the validated args + deps.
const HANDLERS: Record<string, (args: Record<string, unknown>, deps: ToolDeps) => Promise<ToolResult<unknown>>> = {
  get_ai_visibility: (a, d) => getAiVisibility(a as { domain: string }, d),
  run_audit: (a, d) => runAudit(a as { domain: string }, d),
  get_changes: (a, d) => getChanges(a as { domain: string; since?: string }, d),
  compare_competitors: (a, d) => compareCompetitors(a as { domain: string; competitors: string[] }, d),
  track_site: (a, d) => trackSite(a as { domain: string; cadence?: "weekly"; enabled?: boolean }, d),
  untrack_site: (a, d) => untrackSite(a as { domain: string }, d),
  list_tracked_sites: (_a, d) => listTrackedSites({}, d),
  get_monitoring_status: (_a, d) => getMonitoringStatus({}, d),
  get_benchmark: (a, d) => getBenchmark(a as { domain: string; industry?: string; geo?: string }, d),
  get_recommendations: (a, d) => getRecommendations(a as { domain: string }, d),
  get_gtm_plan: (a, d) => getGtmPlan(a as { domain: string; focus?: string; constraints?: string; prior_plan?: string }, d),
  generate_schema: (a, d) =>
    generateSchema(a as { domain: string; type?: "Organization" | "LocalBusiness" | "Product" | "FAQPage" | "auto" }, d),
  get_report: (a, d) => getReport(a as { domain: string }, d),
  check_upgrade_status: (_a, d) => checkUpgradeStatus({}, d),
  get_sample_audit: (_a, d) => getSampleAudit({}, d),
  list_fixes: (a, d) => listFixes(a as { domain: string }, d),
  get_fix_facts: (a, d) => getFixFacts(a as { domain: string }, d),
  get_fix: (a, d) => getFix(a as { domain: string; kind?: string; platform?: string }, d),
  confirm_facts: (a, d) =>
    confirmFacts(a as { domain: string; facts: Record<string, string | null>; seen: FactsSeen }, d),
  check_fix: (a, d) => checkFix(a as { domain: string; id: string }, d),
};

/**
 * Per-tool annotations: the three hints from the tool's declared effect
 * (EFFECTS in src/tools/registry.ts, where the definitions and the rule
 * applied are written down). Accurate against BOTH the MCP spec and the
 * OpenAI plugin review, where a wrong value is a listed rejection reason in
 * either direction ("conservatively true" is as wrong as false). Pinned
 * tool-by-tool in tests/mcp/server.test.ts.
 */
export function annotationsFor(spec: Pick<ToolSpec, "title" | "effect">): {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
} {
  const { readOnlyHint, destructiveHint, openWorldHint } = EFFECTS[spec.effect];
  return { title: spec.title, readOnlyHint, destructiveHint, openWorldHint };
}

/** Format a normalized ToolResult as an MCP tool result. */
export function toCallResult(result: ToolResult<unknown>): CallToolResult {
  if (result.ok) {
    return {
      content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
      structuredContent: result.data as Record<string, unknown>,
    };
  }
  // The auth challenge is transport metadata and leaves the payload entirely.
  // The Apps SDK reads it at `_meta["mcp/www_authenticate"]` — serializing it
  // into the error body as well would put a header the model cannot act on in
  // front of the model, and make it part of an error contract that tests and
  // callers would then pin. Destructured out rather than deleted so the
  // remaining object is still typed.
  const { wwwAuthenticate, ...payload } = result.error;
  // NO `structuredContent` on an error result, and its absence is load-bearing.
  //
  // A tool that declares an outputSchema promises that its `structuredContent`
  // matches that schema. An AUTH_REQUIRED body matches nothing in it, and the
  // two halves of the SDK disagree about whether that is allowed. The SERVER
  // skips output validation when `isError` is set — which is what this code
  // relied on. The CLIENT does not: in client/index.js, callTool validates
  // whenever `structuredContent` is merely PRESENT,
  //
  //     // Only validate structured content if present (not when there's an error)
  //     if (result.structuredContent) { ... }
  //
  // where the comment describes an isError check the code never makes. So every
  // client built on this SDK that had called tools/list — which arms the
  // validator, and which every real client does — got a thrown McpError instead
  // of our error result, for all 20 tools that declare a schema.
  //
  // What that threw away was the AUTH_REQUIRED / PRO_REQUIRED body: the price,
  // the trial terms, the signup link, the get_sample_audit pointer. A keyless
  // user told nothing actionable is the exact funnel failure ./instructions.ts
  // records twice, arriving a third time through the SDK. The payload the model
  // needs is in content[0].text, which no validator inspects; the challenge is
  // in _meta, which no validator inspects either. structuredContent was the one
  // copy of it that had to satisfy a schema written for successes, and it was
  // redundant with the text.
  //
  // And `isError: true` below is load-bearing for a SECOND reason, because the
  // client does read that flag — one line ABOVE the validation branch:
  //
  //     if (!result.structuredContent && !result.isError) throw new McpError(
  //       ... `Tool ${name} has an output schema but did not return structured content`)
  //
  // So dropping structuredContent is only safe BECAUSE the flag is set. The two
  // move together or not at all: remove `isError` here and every error result
  // throws again, just by the other guard and with a different message.
  //
  // Pinned by tests/tools/outputSchemas.test.ts, whose client calls listTools()
  // before every call so the validator is armed the way a real client's is.
  // That loop catches BOTH mistakes, because either one reaches it as a throw
  // rather than as a result.
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    ...(wwwAuthenticate ? { _meta: { "mcp/www_authenticate": wwwAuthenticate } } : {}),
  };
}

/** Pull the normalized error code off a failed ToolResult, for tool_call telemetry. */
function errorCodeOf(result: ToolResult<unknown>): string | undefined {
  return result.ok ? undefined : result.error.code;
}

/** Whether the reply made from `result` carries a `weekly_changes` block, for tool_call telemetry. */
function carriesWeeklyChanges(result: ToolResult<unknown>): boolean {
  return result.ok && (result.data as { weekly_changes?: unknown } | null | undefined)?.weekly_changes !== undefined;
}

/**
 * Belt-and-braces guard around emission. EventSink.emit is fire-and-forget by
 * contract, but we also defend against a sink that throws synchronously so a
 * broken telemetry path can NEVER fail a tool call.
 */
function safeEmit(events: EventSink, event: McpEvent): void {
  try {
    events.emit(event);
  } catch {
    /* swallow: telemetry must not affect the tool path */
  }
}

/*
 * Upper bound on array elements plus object members in one tools/call
 * `arguments` payload. Without it, a single request inside the HTTP body cap
 * (a ~1 MB `competitors` array of numbers) made zod validate and report every
 * element: ~700 MB peak memory, seconds of CPU and a ~29 MB error response.
 * SDK 1.32 added the option for GHSA-46jr-4wx8-v453 but leaves it off by
 * default. 1000 is far above any real call (compare_competitors with a few
 * dozen domains is the largest).
 */
export const MAX_TOOL_INPUT_ELEMENTS = 1000;

/**
 * A shape as the directory surfaces publish it: `next_step` without its trial date. One object per
 * original shape, so neutralShape's identity cache still holds across the servers a host creates.
 */
const directoryShapes = new WeakMap<ZodRawShape, ZodRawShape>();
export function directoryShape(shape: ZodRawShape): ZodRawShape {
  let made = directoryShapes.get(shape);
  if (!made) {
    made = { ...shape, next_step: nextStepDirectoryField };
    directoryShapes.set(shape, made);
  }
  return made;
}

export function createServer(deps: ToolDeps): McpServer {
  // Config-derived, and carries ?source=mcp so a key minted from this link is
  // attributable to the MCP (website-auditor-api stamps acquisition_channel).
  const signupUrl = upgradeLink(deps.config);

  // Whose free audits this service has, if any (a config that only says `freeAudits` means the style's own).
  const freeAudits = deps.config.freeAudits === true && (deps.config.freeAuditsChannel ?? true);

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
      // Injected into the model's system prompt at handshake, which makes this
      // the highest-leverage copy in the package — and twice now the reason the
      // funnel leaked. The full history, and why the string is shaped the way it
      // is, lives in ./instructions.ts; the ordering and proportion it must keep
      // are pinned by tests/mcp/instructionTriggers.test.ts.
      instructions: buildInstructions(
        signupUrl,
        deps.config.upsellStyle,
        deps.transport,
        deps.transport === "http" && oauthEnabled(deps.config),
        deps.config.toolCopy,
        freeAudits,
      ),
    },
  );

  // clientInfo is only known after the `initialize` handshake. Capture it once
  // and reuse it to stamp every tool_call, and to emit the session_init event
  // (installs / agent-origin / first-call latency are all derived from it).
  let clientInfo: ClientInfo | undefined;
  server.server.oninitialized = () => {
    clientInfo = server.server.getClientVersion();
    safeEmit(deps.events, {
      event_type: "session_init",
      client_name: clientInfo?.name,
      client_version: clientInfo?.version,
      is_agent_originated: classifyAgentOrigin(clientInfo?.name),
      transport: deps.transport,
    });
  };

  const neutral = deps.config.toolCopy === "neutral";
  const directory = isDirectoryChannel(deps.config);
  const forSurface = (shape: ZodRawShape): ZodRawShape => (directory && "next_step" in shape ? directoryShape(shape) : shape);
  for (const spec of SERVED_TOOLS) {
    const handler = HANDLERS[spec.name];
    if (!handler) continue;
    // Every tool carries a human `title` plus all three hint annotations —
    // required by the Claude connector directory and the OpenAI plugin review
    // alike. The values are per-tool; see annotationsFor above.
    const annotations = annotationsFor({ ...spec, title: titleFor(spec, deps.config.upsellStyle, deps.config.toolCopy) });
    // The declarative half of Mixed Auth: which tools need a connected account
    // and for what scope. Undefined unless OAuth is configured, so an
    // unconfigured server publishes no `_meta` at all and its tool list is
    // byte-identical to what it served before — see auth/oauth.ts.
    //
    // `_meta` is the only channel the SDK exposes for this: securitySchemes is
    // an Apps SDK extension rather than MCP core, and registerTool's config
    // accepts no top-level field for it, so a value placed anywhere else would
    // be dropped before it reached the wire.
    const securitySchemes = securitySchemesFor(spec, deps.config, deps.transport);
    server.registerTool(
      spec.name,
      {
        title: titleFor(spec, deps.config.upsellStyle, deps.config.toolCopy),
        description: descriptionFor(spec, deps.config.upsellStyle, deps.config.toolCopy, freeAudits),
        // Neutral copy reaches the schemas too: the portal shows their field
        // descriptions beside the tool's (see tools/neutralSchemas.ts).
        inputSchema: neutral ? neutralShape(spec.inputSchema) : spec.inputSchema,
        // Declared where a tool has a stable result shape. The portal flags
        // every tool without one ("so models can better understand this tool's
        // results"); the SDK also validates `structuredContent` against it on
        // success, which is why the schemas in outputSchemas.ts are written to
        // match reality rather than to tighten it.
        // On the directory surfaces `next_step` is published without its trial date (see nextStepDirectoryField).
        ...(spec.outputSchema ? { outputSchema: neutral ? neutralShape(forSurface(spec.outputSchema)) : forSurface(spec.outputSchema) } : {}),
        annotations,
        ...(securitySchemes ? { _meta: { securitySchemes } } : {}),
      },
      async (args: Record<string, unknown>) => {
        // Before the handler builds a message that may state the price; not
        // counted in the tool's duration. Never for a local tool: the sample
        // is promised to need no network, so it states the last price read.
        // A refresh that fails is the old price, never a failed tool call.
        if (deps.refreshPrice && spec.effect !== "local") await deps.refreshPrice().catch(() => undefined);
        const startedAt = Date.now();
        // A PRO_REQUIRED is worded for this tool, with the member's own facts (tools/upgradeOffer.ts).
        const result = await withUpgradeOffer(await handler(args ?? {}, deps), { tool: spec.name, args: args ?? {}, deps });
        // Fire-and-forget: emit() never throws, and telemetry is not awaited, so
        // a metrics failure cannot affect the tool response.
        safeEmit(deps.events, {
          event_type: "tool_call",
          tool_name: spec.name,
          client_name: clientInfo?.name,
          client_version: clientInfo?.version,
          is_agent_originated: classifyAgentOrigin(clientInfo?.name),
          success: result.ok,
          error_code: errorCodeOf(result),
          duration_ms: Date.now() - startedAt,
          transport: deps.transport,
          // Read from the result this reply is made from, so it says what was returned.
          weekly_changes_attached: carriesWeeklyChanges(result),
        });
        return toCallResult(result);
      },
    );
  }

  // Prompts are the only discovery surface in this package that a HUMAN drives:
  // hosts render them as clickable affordances, so unlike the tool list they do
  // not depend on the model first connecting the conversation to the capability.
  // See ./prompts.ts for why that distinction is the whole point.
  for (const spec of PROMPT_SPECS) {
    const message = (args: Record<string, string>) => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: spec.render(args) } }],
    });
    // Two arities: with an argsSchema the SDK hands the callback the parsed
    // args, without one it hands it only the request extra. Registering the
    // argument-free prompt through the first form would make hosts render an
    // empty form for the one prompt whose whole value is being a single click.
    if (spec.argsSchema) {
      server.registerPrompt(
        spec.name,
        { title: spec.title, description: spec.description, argsSchema: spec.argsSchema },
        (args) => message(args as Record<string, string>),
      );
    } else {
      server.registerPrompt(spec.name, { title: spec.title, description: spec.description }, () => message({}));
    }
  }

  return server;
}
