/**
 * get_recommendations [any key]
 *
 * Read-only. Returns the next steps from the domain's latest audit, each built
 * from that audit's own evidence (website-auditor-api #131, card 227). Wired to
 * `client.getRecommendations` (GET /api/recommendations); the client strips the
 * API's `success` envelope, so this tool returns `{ run_id, tier?,
 * recommendations: [{ id, rank, action, why, expected_impact, effort, source,
 * evidence, locked?, fix_id? }] }` — `tier` is absent only when the API fell
 * back to its score-based list and could not read the subscription (an error,
 * or no answer in time).
 *
 * Needs a key, not a subscription: the API decides the tier from the key's own
 * standing — Pro gets the whole list, a key without Pro the free one — so the
 * pre-flight (gateKeyedTool) refuses only a missing or rejected key.
 */
import type { Recommendations } from "../api/types.js";
import { startWeeklyChanges } from "./weeklyChanges.js";
import { nextStepField } from "./nextStep.js";
import { dashboardLink, dashboardField } from "./dashboardLink.js";
import { gateKeyedTool, fromApiError, isNoAuditOnRecord, noAuditYet, ok, type ToolDeps, type ToolResult } from "./context.js";

export interface GetRecommendationsArgs {
  domain: string;
}

export async function getRecommendations(
  args: GetRecommendationsArgs,
  deps: ToolDeps,
): Promise<ToolResult<Recommendations>> {
  const gate = await gateKeyedTool(deps, undefined, args.domain);
  if (gate) return gate;

  // Started beside the read; dropped when the API serves the free list. The read
  // may go unused; it is cached for five minutes.
  const weeklyRead = startWeeklyChanges(deps);
  try {
    const recommendations = await deps.client.getRecommendations({ domain: args.domain });
    // Gated by key only: the API serves a key without Pro the free list, and
    // that caller gets no link. `dashboardLink` checks the tier itself. The
    // reply has no `summary`, so the note stays in `dashboard.note`.
    const free = recommendations.tier === "free";
    const [link, weekly, next] = await Promise.all([
      free ? null : dashboardLink(deps, "get_recommendations", args.domain),
      free ? {} : weeklyRead.result(),
      free ? {} : nextStepField(deps, { tool: "get_recommendations", domain: args.domain }),
    ]);
    return ok({ ...recommendations, ...dashboardField(link), ...weekly, ...next });
  } catch (e) {
    // The API's 404 "No audit on record": nothing to report yet, not a failure.
    if (isNoAuditOnRecord(e)) return noAuditYet(deps, args.domain);
    return fromApiError(e, deps.config, deps.transport, deps.authVia, args.domain);
  }
}
