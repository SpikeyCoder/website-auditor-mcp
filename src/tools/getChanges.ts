/**
 * get_changes [Pro]
 *
 * Pro-gated. Reports the latest like-for-like change in a domain's AI
 * visibility from its stored snapshot history, through `client.getChanges`
 * (GET /api/ai-visibility-history). Only between snapshots that asked the same
 * question: the same business name looked for, and the same queries, which
 * carry the market and the category. When there is no such pair, including a
 * re-baseline after the question changed, a Pro caller gets a clearly-flagged
 * NOT_YET_AVAILABLE saying why — never a fabricated delta.
 *
 * The delta *computation* lives in `computeChanges` and the pairing rule in
 * `sameQuestion` (mappers.ts), both unit-tested.
 */
import type { Changes } from "../api/types.js";
import { readAnswers, sayAnswers, type AnswersThisWeek } from "./answersThisWeek.js";
import { gateProTool, fromApiError, ok, type ToolDeps, type ToolResult } from "./context.js";

export interface GetChangesArgs {
  domain: string;
  since?: string;
}

/** `answers_this_week` only for a tracked site whose week could be read. */
export type GetChangesResult = Changes & { answers_this_week?: AnswersThisWeek };

export async function getChanges(args: GetChangesArgs, deps: ToolDeps): Promise<ToolResult<GetChangesResult>> {
  const gate = await gateProTool(deps, args.domain);
  if (gate) return gate;

  const reading = readAnswers(deps, args.domain);
  try {
    const changes = await deps.client.getChanges({ domain: args.domain, since: args.since });
    const week = (await reading).of(args.domain);
    if (!week) return ok(changes);
    return ok({ ...changes, answers_this_week: week, summary: [changes.summary, sayAnswers(week)].filter(Boolean).join(" ") });
  } catch (e) {
    const failed = fromApiError(e, deps.config, deps.transport, deps.authVia, args.domain);
    // No two scores to compare yet, as in a new customer's first week: the answers behind the one there is still say
    // who was named.
    if (!failed.ok && failed.error.code === "NOT_YET_AVAILABLE") {
      const week = (await reading).of(args.domain);
      if (week) return { ...failed, error: { ...failed.error, message: `${failed.error.message} ${sayAnswers(week)}` } };
    }
    return failed;
  }
}
