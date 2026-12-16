/**
 * `next_step`: one offer, on the success replies of run_audit, get_ai_visibility,
 * get_recommendations and get_report, for a trialing member who has not tracked a
 * site: to track the site they just asked about against a competitor, with the
 * first weekly check coming back before the trial ends.
 *
 * WHY. Since 2026-10-15 only 1 of 13 trial users tracked a site, and the ones who
 * tracked a site and compared it with a competitor converted best. The member is
 * already in the assistant with their own audit in front of them, which is where
 * the offer costs one sentence.
 *
 * THE RULES.
 *   * WHO and WHEN are website-auditor-api's (POST /api/mcp/next-step): a running
 *     trial, no track_site yet, a site that is theirs, at most once a day and three
 *     a trial, every one logged, and the day-1 email skipped for a member who takes
 *     it up. This module asks, and words the answer.
 *   * Asked only for an account known to be trialing (the subscription lookup the
 *     weekly block already uses, cached), so no other account costs a call, and
 *     only AFTER the tool has succeeded with its own answer: never on an error
 *     reply, never for get_sample_audit, never for a free audit.
 *   * Fail soft: any failure, or an answer of another shape, or no answer inside
 *     NEXT_STEP_TIMEOUT_MS, means the reply goes out unchanged.
 *   * It is about the site the user just asked about, and says only what tracking
 *     does and when the first update comes. On the two directory surfaces
 *     (isDirectoryChannel: the ChatGPT app, the Claude connector), whose rules
 *     forbid promotion (OpenAI: a plugin must not "promote upgrades", and tool
 *     responses carry "only data directly relevant to the user's request"; see
 *     config.ts), the sentence names no plan, no trial and no trial date, and the
 *     `trial_ends` field is left out. Other surfaces say the offer in full.
 *   * Nothing the API sends is trusted as words: the site must be a bare host and
 *     the competitor a plain business name (one that is not becomes "a competitor
 *     you name"), since both land in a model's context.
 */
import { createHash } from "node:crypto";
import type { NextStep, NextStepFacts } from "../api/types.js";
import { normalizeDomain } from "../api/domain.js";
import { isDirectoryChannel, type WaConfig } from "../config.js";
import type { ToolDeps } from "./context.js";

/** The tools whose success reply may carry the field. */
export const NEXT_STEP_TOOLS = ["run_audit", "get_ai_visibility", "get_recommendations", "get_report"] as const;
export type NextStepTool = (typeof NEXT_STEP_TOOLS)[number];

/** The whole field, lookup of the plan included: a reply never waits longer for it. */
export const NEXT_STEP_TIMEOUT_MS = 1500;

/**
 * A definite "no step" from the API is remembered per account and site, as weekly_changes' read is per account: the
 * answer is almost always no (one a day, three a trial), and each ask is a round trip beside
 * the work the reply rides on. Never a failure or a timeout, and never a step that was offered.
 * Keyed by a hash of the key, per process; short, because the limits are the API's.
 */
export const NEXT_STEP_NO_TTL_MS = 5 * 60 * 1000;
export const NEXT_STEP_MAX_ENTRIES = 500;
const noUntil = new Map<string, number>();

/** Test seam: forget every remembered no. */
export function clearNextStepCache(): void {
  noUntil.clear();
}

/** One account's answer about one site: the API's no can be about the site (it is not the member's own). */
const answerKey = (apiKey: string, host: string) => createHash("sha256").update(`${apiKey}\n${host}`).digest("hex");

export const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
/** A plain business name: letters, digits and the punctuation a name carries; the API applies the stricter rule first. */
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} .,&'’-]{0,46}[\p{L}\p{N}.]$/u;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2026-11-26" as "November 26" (a calendar date: no time zone to get wrong), or null for anything else. */
function sayDay(date: unknown): string | null {
  if (typeof date !== "string" || !DATE_RE.test(date)) return null;
  const month = Number(date.slice(5, 7));
  const dayOfMonth = Number(date.slice(8, 10));
  if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31) return null;
  return `${MONTHS[month - 1]} ${dayOfMonth}`;
}

export function plainName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!NAME_RE.test(trimmed) || /https?:|www\./i.test(trimmed)) return null;
  return trimmed;
}

/**
 * The reply field from the API's facts, worded for this surface. Throws for a
 * site that is not a bare host: such an answer is no offer at all.
 */
export function buildNextStep(facts: NextStepFacts, config: Pick<WaConfig, "upsellStyle" | "toolCopy" | "freeAuditsChannel">): NextStep {
  if (typeof facts.site !== "string" || !HOST_RE.test(facts.site)) throw new Error("next_step: the site is not a host");
  const competitor = plainName(facts.competitor);
  const first = sayDay(facts.first_change_date);
  const trialEnds = sayDay(facts.trial_ends);
  const directory = isDirectoryChannel(config);
  const against = competitor ?? "a competitor you name";
  let summary =
    `${directory ? "" : "You're on a Pro trial. "}I can track ${facts.site} against ${against} and check each week whether AI assistants recommend you or them.`;
  if (first) {
    summary += ` Your first update comes back on ${first}`;
    summary += !directory && facts.first_change_before_trial_end === true && trialEnds
      ? `, before your trial ends on ${trialEnds}.`
      : ".";
  }
  return {
    kind: "track_competitor",
    site: facts.site,
    competitor,
    first_change_date: first ? (facts.first_change_date as string) : null,
    ...(!directory && trialEnds ? { trial_ends: facts.trial_ends as string } : {}),
    summary,
  };
}

function rememberNo(key: string): void {
  noUntil.delete(key);
  while (noUntil.size >= NEXT_STEP_MAX_ENTRIES) {
    const oldest = noUntil.keys().next().value;
    if (oldest === undefined) break;
    noUntil.delete(oldest);
  }
  noUntil.set(key, Date.now() + NEXT_STEP_NO_TTL_MS);
}

function isFacts(x: unknown): x is NextStepFacts {
  if (typeof x !== "object" || x === null) return false;
  const f = x as Record<string, unknown>;
  return f.kind === "track_competitor" && typeof f.site === "string";
}

/**
 * The reply's optional field: `{ next_step }` when this member should be offered
 * the step for `tool` about `domain`, else `{}`. Call it only once the tool has
 * succeeded. Never throws, and never waits longer than NEXT_STEP_TIMEOUT_MS.
 */
export async function nextStepField(
  deps: ToolDeps,
  args: { tool: NextStepTool; domain: string },
): Promise<{ next_step?: NextStep }> {
  const apiKey = deps.config.apiKey;
  if (!apiKey || !(NEXT_STEP_TOOLS as readonly string[]).includes(args.tool)) return {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const attempt = (async (): Promise<{ next_step?: NextStep }> => {
      const resolved = await deps.subscriptions.resolve(apiKey);
      if (!(resolved.verified && resolved.tier === "pro" && resolved.trialing === true)) return {};
      const key = answerKey(apiKey, normalizeDomain(args.domain));
      if ((noUntil.get(key) ?? 0) > Date.now()) return {};
      const answer = (await deps.client.getNextStep({
        tool: args.tool, site: args.domain, surface: deps.config.linkChannel ?? "mcp", timeoutMs: NEXT_STEP_TIMEOUT_MS,
      })) as { next_step?: unknown } | null;
      const facts = answer && typeof answer === "object" ? answer.next_step : null;
      if (!isFacts(facts)) {
        // Only the API's own "none" is a no worth remembering; an answer of another shape is not.
        if (answer && typeof answer === "object" && facts === null) rememberNo(key);
        return {};
      }
      return { next_step: buildNextStep(facts, deps.config) };
    })().catch((): { next_step?: NextStep } => ({}));
    return await Promise.race([
      attempt,
      new Promise<{}>((resolve) => { timer = setTimeout(() => resolve({}), NEXT_STEP_TIMEOUT_MS); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
