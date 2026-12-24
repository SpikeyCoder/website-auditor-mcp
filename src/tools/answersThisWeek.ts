/**
 * `answers_this_week`: what the week's answers behind a tracked site's score
 * said, on get_monitoring_status and get_changes.
 *
 * WHY. Both told a paying member a score and its change, "0/100 (unchanged)",
 * while the answers behind it (who the assistants named instead, for which
 * question, and where to get listed next) stayed on the dashboard.
 *
 * THE RULES.
 *   * GET /api/weekly-answers decides every fact: the member's own tracked
 *     questions and the competitors on their dashboard list. Nothing is worked
 *     out here beyond putting the counts in sentences.
 *   * "Named", never "recommended": that is what is counted.
 *   * An extra. Read beside the tool's own read, and any failure (an API from
 *     before the route included) means the reply goes out as it did without it.
 *   * Neutral words: facts about the member's site. No price, no plan, and no
 *     tool name.
 */
import { z } from "zod";
import { normalizeDomain } from "../api/domain.js";
import type { WeeklyAnswers } from "../api/types.js";
import type { ToolDeps } from "./context.js";

/** The API gives up on a slow site after 7 s and sends the others: this leaves it time to. */
export const ANSWERS_TIMEOUT_MS = 10_000;
/** Questions put in words; the rest are in the data. */
const SAID_QUESTIONS = 2;
const SAID_RIVALS = 3;

const rivals = z.array(z.object({
  name: z.string(),
  answers: z.number().describe("Answers that named it."),
}).passthrough());

export const answersThisWeekShape = z.object({
  week: z.string().describe("The Monday (UTC) of the weekly check these answers are from."),
  complete: z.boolean().describe("False while that check is still running: the counts can still grow."),
  answers: z.number().describe("Assistant answers to the member's tracked questions the site was looked for in."),
  named: z.number().nullable().describe("How many of them named the site; null when its name was not looked for yet, never 0."),
  before: z.object({
    week: z.string(), answers: z.number(), named_before: z.number(), named_after: z.number(),
  }).passthrough().nullable().describe("The check before, over the answers both have (same question, same assistant); null without one."),
  rivals: rivals.describe("Competitors on the member's dashboard list that the answers named, most named first."),
  rivals_checked: z.number().describe("How many competitors on that list the answers were read for; one added since that check was not."),
  questions: z.array(z.object({
    text: z.string(), answers: z.number(), named: z.number().nullable(), rivals,
  }).passthrough()).describe("The same, for each tracked question answered."),
  changes: z.array(z.object({
    type: z.string(), title: z.string(), detail: z.string(),
  }).passthrough()).describe("What changed since the check before, beyond the usual variation between answers."),
  next_step: z.object({
    kind: z.string().describe('"listing" (a platform to be listed on) or "article" (one to be included in).'),
    name: z.string(), title: z.string(),
    answers: z.number().describe("Answers that cited it over the last 12 weeks and the newest audit: not this week's count."),
    url: z.string().nullable(),
  }).passthrough().nullable().describe("The first open task on the member's dashboard; null with none open."),
  next_check: z.string().describe("The day of the next weekly check."),
}).passthrough();

export type AnswersThisWeek = z.infer<typeof answersThisWeekShape>;

const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
const listed = (parts: string[]): string =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

/** The week in a few sentences; the caller's sentence before it names the site. */
export function sayAnswers(w: AnswersThisWeek): string {
  const said: string[] = [];
  const when = w.complete ? `In the week of ${w.week}` : `So far in the week of ${w.week}, with the check still running`;
  if (w.named === null) {
    said.push(`${when}, assistants gave ${plural(w.answers, "answer")} to its tracked questions; whether they named the site is not known yet.`);
  } else {
    // Beside another week's count only over the answers both have: a week with more answers is not a rise.
    const b = w.before && w.before.answers > 0 ? w.before : null;
    const before = !b ? ""
      : b.answers === w.answers ? ` (${b.named_before} in the week of ${b.week})`
        : ` (of the ${plural(b.answers, "answer")} both checks have, ${b.named_before} in the week of ${b.week} and ${b.named_after} now)`;
    said.push(`${when}, assistants named the site in ${w.named} of ${plural(w.answers, "answer")} to its tracked questions${before}.`);
  }
  if (w.rivals.length > 0) {
    said.push(`Competitors on its list they named most: ${listed(w.rivals.slice(0, SAID_RIVALS)
      .map((r, i) => `${r.name} (${i === 0 ? plural(r.answers, "answer") : r.answers})`))}.`);
  } else if (w.rivals_checked > 0) {
    said.push(`They named none of the ${plural(w.rivals_checked, "competitor")} on its list that this check looked for.`);
  }
  // The questions it lost by most: named least of all, with a competitor named most.
  const lost = w.questions
    .flatMap((q) => (q.named !== null && q.rivals[0] && q.rivals[0].answers > q.named ? [{ q, top: q.rivals[0], named: q.named }] : []))
    .sort((a, b) => (b.top.answers - b.named) - (a.top.answers - a.named))
    .slice(0, SAID_QUESTIONS);
  for (const { q, top, named } of lost) {
    said.push(`For "${q.text}", ${top.name} was named in ${top.answers} of ${plural(q.answers, "answer")} and the site in ${named === 0 ? "none" : named}.`);
  }
  if (w.changes[0]) said.push(`New since the check before: ${w.changes[0].title}.`);
  if (w.next_step) {
    said.push(`First open step on its dashboard: ${w.next_step.title}, which assistants cited in ${plural(w.next_step.answers, "answer")} over the last 12 weeks.`);
  }
  return said.join(" ");
}

/** A domain's host, or null for one normalizeDomain refuses and the API tracks all the same (xn--p1ai, a_b.com). */
function hostOf(domain: string): string | null {
  try {
    return normalizeDomain(domain);
  } catch {
    return null;
  }
}

export interface AnswersRead {
  /** The site's week, or undefined when there is none to say. Never throws, whatever the domain. */
  of(domain: string | undefined): AnswersThisWeek | undefined;
  /** Tracked sites the API left out: it reads the newest ten. */
  more: number;
}

/** Each site's week. Never throws. *domain* asks for that site alone. */
export async function readAnswers(deps: ToolDeps, domain?: string): Promise<AnswersRead> {
  const found = new Map<string, AnswersThisWeek>();
  // Asked for one site, the API has matched the spelling (münchen.de is stored as xn--mnchen-3ya.de): its one row is it.
  const of = (asked: string | undefined) => domain !== undefined ? [...found.values()][0]
    : asked ? found.get(asked) ?? found.get(hostOf(asked) ?? asked) : undefined;
  let read: WeeklyAnswers = { sites: [], more: 0 };
  try {
    read = await deps.client.getWeeklyAnswers({ domain, timeoutMs: ANSWERS_TIMEOUT_MS });
    for (const site of read.sites) {
      // `state` other than "ready" is a site with no answers yet, which the score's own words already cover.
      if (site?.week?.state !== "ready" || typeof site.domain !== "string" || !site.domain.trim()) continue;
      const { state: _state, ...week } = site.week;
      const parsed = answersThisWeekShape.safeParse(week);
      if (parsed.success) found.set(hostOf(site.domain) ?? site.domain, parsed.data);
    }
  } catch {
    // The reply goes out without it.
  }
  return { of, more: read.more };
}
