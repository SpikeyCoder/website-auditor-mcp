/**
 * Declared output shapes, one per tool.
 *
 * WHY THESE EXIST. The Apps SDK portal flags every tool that declares no
 * `outputSchema` — "so models can better understand this tool's results". That
 * is the whole purpose: these are DOCUMENTATION FOR THE MODEL, published
 * alongside the input schema so a caller knows what it is getting before it
 * calls. They are not a validation gate we want, and treating them as one is
 * how they break things.
 *
 * WHY THEY ARE PERMISSIVE. The MCP SDK validates a tool's `structuredContent`
 * against this schema on every SUCCESSFUL call and throws `McpError` when it
 * does not match — TWICE, once on each side of the wire: the server before
 * sending (server/mcp.js → validateToolOutput) and the client on receipt
 * (client/index.js → callTool). A schema stricter than reality therefore does
 * not report a problem — it MANUFACTURES one, turning a working tool into a
 * hard failure in production. The upstream
 * types this mirrors say so explicitly ("only the fields the MCP reads are
 * typed; real rows carry more"), so:
 *
 *   * anything optional in the TypeScript type is `.optional()` here;
 *   * anything nullable is `.nullable()`;
 *   * every NESTED object that carries upstream data is `.passthrough()`, which
 *     is also the honest thing to publish — it emits `additionalProperties:
 *     true`, telling the model more fields may appear rather than implying a
 *     closed set. This does NOT reach the top level: the SDK wraps the exported
 *     raw shape in a plain `z.object(shape)`, so each tool's root object
 *     publishes `additionalProperties: false`. That is accurate today — every
 *     root key each tool returns is declared below — but it is the SDK's choice
 *     rather than this file's, and adding an undeclared root key would make the
 *     published schema wrong before it made anything fail;
 *   * fields whose VALUES come from upstream are typed `z.string()` rather than
 *     enums, even where a union type narrows them locally.
 *
 * Enums appear only where this package constructs the literal itself.
 *
 * Error results are unaffected by anything in this file — but NOT for the
 * reason this comment gave for most of its life, and the difference cost every
 * gated tool its refusal copy. The old claim was that "the SDK returns early on
 * isError". Only the SERVER does. The client's validation branch is gated on
 * presence alone — `if (result.structuredContent)`, no isError test — so an
 * error body carrying that field was measured against the success schema above
 * and thrown away as an McpError before the caller saw it.
 *
 * What makes error results safe is therefore not a property of the SDK but a
 * decision in src/mcp/server.ts → toCallResult: an error result carries NO
 * `structuredContent` at all. The AUTH_REQUIRED / PRO_REQUIRED payload travels
 * in `content[0].text` and the challenge in `_meta["mcp/www_authenticate"]`,
 * neither of which any validator inspects. Do not "restore" structuredContent
 * on the error path to make an error machine-readable — that is the bug.
 *
 * WHAT KEEPS THEM HONEST. tests/tools/outputSchemas.test.ts runs the success
 * payload of every tool fixture in the suite through the matching schema. A
 * schema tightened past what a real response carries fails there rather than in
 * front of a user.
 */
import { z } from "zod";
import type { ZodRawShape } from "zod";
import { PAID_PLANS } from "../api/plans.js";
import { answersThisWeekShape } from "./answersThisWeek.js";

/** An object that mirrors upstream data: extra keys are expected, not an error. */
const open = <T extends ZodRawShape>(shape: T) => z.object(shape).passthrough();

// ─── shared fragments ──────────────────────────────────────────────────────

// NULLABLE, and it had to widen in the same commit as the mapper: the SDK
// validates `structuredContent` against this on BOTH sides of the wire
// (server/mcp.js throws McpError on a mismatch), so a null arriving against
// `z.number()` would turn a successful, quota-spending audit into an error
// naming neither the domain nor the engine.
const engineScores = open({
  chatgpt: z.number().nullable(),
  perplexity: z.number().nullable(),
  claude: z.number().nullable(),
  gemini: z.number().nullable(),
  google_ai_overviews: z.number().nullable(),
  copilot: z.number().nullable(),
}).describe(
  "Per-engine AI-visibility score, 0–100. NULL means the engine was not "
  + "scored — see engine_status for which of the two reasons. A null is NOT a "
  + "zero: zero means the engine answered and never named the business.");

const engineStatus = open({
  chatgpt: z.enum(["scored", "unanswered", "not_asked"]),
  perplexity: z.enum(["scored", "unanswered", "not_asked"]),
  claude: z.enum(["scored", "unanswered", "not_asked"]),
  gemini: z.enum(["scored", "unanswered", "not_asked"]),
  google_ai_overviews: z.enum(["scored", "unanswered", "not_asked"]),
  copilot: z.enum(["scored", "unanswered", "not_asked"]),
}).describe(
  "Why each engine's score is what it is. 'scored' — the engine answered and "
  + "the number is a measurement. 'unanswered' — it was asked and returned "
  + "nothing, so there is no score; do not report it as 0. 'not_asked' — it "
  + "was not part of this run at all — Google AI Overviews and Microsoft "
  + "Copilot are asked on paid plans only.");

const enginePresence = open({
  chatgpt: z.boolean().nullable(),
  perplexity: z.boolean().nullable(),
  claude: z.boolean().nullable(),
  gemini: z.boolean().nullable(),
  google_ai_overviews: z.boolean().nullable(),
  copilot: z.boolean().nullable(),
}).describe(
  "Whether the site appeared at all on each engine. Distinct from the scores: "
  + "an engine can have appearances yet a low score, or the reverse. NULL when "
  + "the engine was not scored — false would assert it did not name the "
  + "business, which is a claim an unmeasured engine cannot support.");

const engineChange = open({
  engine: z.string(),
  from: z.number(),
  to: z.number(),
  delta: z.number(),
});

const trendWindow = open({
  window_days: z.number(),
  from_score: z.number(),
  to_score: z.number(),
  score_delta: z.number().nullable().describe(
    "The overall move across the window, or null when its two endpoints were answered by different engines — an "
    + "overall over a different set of engines is a different quantity. `overall_note` says which engines answered "
    + "each; engine_changes still compares every engine that answered both."),
  engine_changes: z.array(engineChange),
  snapshots: z.number().describe("Snapshots that fell inside this window."),
  from_captured_at: z.string().optional().describe("When the snapshot this window compares against was captured."),
  skipped_snapshots: z.number().optional().describe(
    "Snapshots in the window that were not compared: they asked a different question (another business name, "
    + "market or queries), or do not record what they asked."),
  overall_note: z.string().optional().describe(
    "Present exactly when score_delta is null: which engines answered each endpoint. Relay it — a null delta for "
    + "this reason reads like one for want of history otherwise."),
});

const aiVisibilityTrend = open({
  change_7d: trendWindow.nullable().describe(
    "Null when the window holds no earlier snapshot that asked the same question as the latest."),
  change_30d: trendWindow.nullable(),
  snapshots_analyzed: z.number(),
  latest_captured_at: z.string(),
  includes_simulated: z.boolean().describe(
    "Always false: simulated snapshots are left out of the trend. Kept for clients that read it."),
  question_note: z.string().optional().describe(
    "Present when what the snapshots asked shaped the trend: no earlier snapshot asked the latest one's "
    + "question, snapshots from the last 30 days were not compared, or the latest snapshot does not record "
    + "what it asked. Relay it — a difference between scores that answered different questions is not a "
    + "change in visibility."),
});

const aiVisibilitySource = open({
  domain: z.string(),
  answers: z.number().describe("Answers citing this domain — not citation entries."),
  platforms: z.array(z.string()),
  ownership: z.string().describe('"yours" | "competitor" | "third_party". Competitor rows are context, not targets.'),
  url: z.string().nullable(),
  title: z.string(),
});

// Every field optional but `severity`, which toAuditSummary filters on and so
// must exist. The rest are copied VERBATIM from upstream result rows
// (mappers.ts toAuditSummary) with no defaulting — and mappers.ts guards the
// same field names with `?? ""` elsewhere, which is the repo's own evidence
// that they arrive missing. Requiring them here would have turned a successful,
// quota-spending run_audit into an McpError.
const auditIssue = open({
  name: z.string().optional(),
  severity: z.string(),
  module: z.string().optional(),
  url: z.string().optional(),
  details: z.string().optional(),
  recommendation: z.string().optional(),
});

// Emitted beside a delta by get_changes, at its root, and by
// get_monitoring_status, inside `change`: spread rather than nested for that
// reason. The note is get_changes' alone; monitoring puts its note on the site.
const comparedSpan = {
  from_captured_at: z.string().optional().describe("When the earlier snapshot compared was captured."),
  to_captured_at: z.string().optional().describe("When the later one was."),
  skipped_snapshots: z.number().optional().describe(
    "Snapshots passed over because they asked a different question (another business name, market or "
    + "queries) or do not record what they asked."),
};

// Snapshots record neither competitors nor audit issues, so these lists are
// always empty. They stay for clients that read them, and say so, since an
// empty new_issues otherwise reads as "no new issues".
const alwaysEmpty = (what: string) => z.array(z.unknown()).describe(
  `Always empty: AI-visibility snapshots record no ${what}. Kept for clients that read it.`);

const changes = open({
  score_delta: z.number().nullable().describe(
    "The overall move, or null when the two snapshots were answered by different engines: the overall is computed "
    + "over the engines that answered, so an overall over a different set of engines is a different quantity and is "
    + "not subtracted. `overall_note` says which engines answered each; engine_changes still compares every engine "
    + "that answered both."),
  engine_changes: z.array(engineChange),
  competitor_changes: alwaysEmpty("competitors"),
  new_issues: alwaysEmpty("audit issues"),
  resolved_issues: alwaysEmpty("audit issues"),
  ...comparedSpan,
  overall_note: z.string().optional().describe(
    "Present exactly when score_delta is null: which engines answered each snapshot. Relay it."),
});

// ─── the recommendation gap and the stance counts  ───────

const GAP_STATE = z.enum(["behind", "level", "ahead", "no_rival", "no_local_rival", "not_enough_answers"]);

const recommendationGap = open({
  state: GAP_STATE.describe("Which kind of gap this is, or why there is none."),
  gap_points: z.number().nullable().describe(
    "Points behind the top rival in the answers that RECOMMEND the site (negative when ahead). Null, never 0, "
    + "when there is no rival or too few answers."),
  rival: z.string().nullable().describe(
    "The top BEATABLE rival: marketplaces, delivery and booking apps, directories and national chains are left "
    + "out. Null when none is recommended."),
  rival_recommended: z.number().nullable(),
  tied_with: z.array(z.string()).describe("Other rivals tied for the top: one gap, all named."),
  you_recommended: z.number().nullable(),
  answers: z.number().nullable().describe("The answers this is a share of: one per question, per assistant."),
  per_engine: z.array(open({
    engine: z.string(),
    state: GAP_STATE.or(z.literal("not_measured")).nullable(),
    gap_points: z.number().nullable(),
    you_recommended: z.number().nullable(),
    rival_recommended: z.number().nullable(),
    answers: z.number().nullable(),
  })),
  sentence: z.string().describe("One plain sentence to read back to the owner; also folded into summary."),
});

const stanceCounts = open({
  recommended: z.number(),
  mentioned: z.number(),
  cautioned: z.number(),
  unclear: z.number().describe("The rules could not say how the answer treated the site. Not negative."),
  not_named: z.number(),
  answers: z.number(),
});

const comparisonRecommendationGap = open({
  state: z.enum(["behind", "level", "ahead"]),
  gap_points: z.number().describe("Positive when the top competitor is recommended more often."),
  rival: z.string().describe("The competitor you trail most (when you lead every competitor, the one you lead least), compared on the assistants that answered for both sites."),
  tied_with: z.array(z.string()).describe("Other competitors with identical counts over the identical basis: one gap, all named."),
  same_questions: z.boolean().nullable().describe(
    "Whether both audits asked the same set of questions; null when either did not record them."),
  assistants: z.array(z.string()).nullable().describe(
    "The assistants the figures are over: those that answered for both sites. Null when that could not be checked."),
  rival_recommended: z.number(),
  rival_answers: z.number(),
  you_recommended: z.number(),
  you_answers: z.number(),
  not_compared: z.array(z.string()).describe("Competitors left out because their audit recorded no stances."),
  sentence: z.string(),
  by_competitor: z.array(open({
    domain: z.string(),
    same_questions: z.boolean().nullable(),
    assistants: z.array(z.string()).nullable(),
    state: z.enum(["behind", "level", "ahead"]),
    gap_points: z.number(),
    recommended: z.number(),
    answers: z.number(),
    you_recommended: z.number().describe("Your recommended answers on the same basis as this competitor's figures."),
    you_answers: z.number().describe("Your answers on the same basis as this competitor's figures."),
    unverified: z.boolean().describe("True when this competitor's business name could not be verified."),
  })),
});

// ─── the dashboard link ────────────────────────────────────────────────────

/**
 * `dashboard`, on seven tools' success replies (tools/dashboardLink.ts). The
 * roots are closed objects, so the key has to be declared on each of them or a
 * reply that carries it fails validation on both sides of the wire. Optional:
 * a caller without Pro gets no key at all.
 */
const dashboardLinkField = z.object({
  url: z.string().describe("The member's own dashboard page."),
  note: z.string().describe("One line naming what the page shows; the same text is in summary where a reply has one."),
}).optional();

// ─── weekly changes (trial accounts) ───────────────────────────────────────

/** `weekly_changes`, on five tools' success replies (tools/weeklyChanges.ts). Optional: only some accounts get it. */
const weeklyChangesField = z.object({
  summary: z.string().describe("How the tracked sites' scores moved, each change given since a date, or that nothing moved, or that no site is tracked. A short headline per site."),
  tracking: z.boolean().describe("Whether the account tracks at least one site."),
  next_check_at: z.string().nullable().describe("When the next weekly check runs; null when unknown. May be in the past when a check is overdue (then `next_check_due` is true)."),
  next_check_due: z.boolean().optional().describe("True when next_check_at is already past."),
  sites: z.array(z.object({
    domain: z.string(),
    latest_score: z.number().nullable(),
    score_delta: z.number().nullable().describe("The overall move since `since`; null with no like-for-like pair or when different assistants answered."),
    since: z.string().nullable().describe("Date of the earlier snapshot the move is measured from."),
    engines: z.array(z.object({ engine: z.string().describe("The assistant's key."), label: z.string().describe("Its display name."), delta: z.number() })).describe("The assistants that moved most, at most three."),
    detail: z.string().optional().describe("The rest of what the monitoring status says about this site: caveats, notes, assistant moves."),
  })).describe("At most three tracked sites."),
}).optional().describe("Present on some accounts: how the tracked sites' scores moved, each since a date.");

// ─── the track-a-competitor offer (trial accounts) ─────────────────────────

/**
 * The fields of `next_step` every surface carries. Descriptions are plain facts: they are
 * published in tools/list beside each tool, and the directory portals read them.
 */
const nextStepFacts = {
  kind: z.literal("track_competitor").describe("What the step is: tracking the site against a competitor."),
  site: z.string().describe("The site the reply is about, which would be tracked."),
  competitor: z.string().nullable().describe("A business the member's own audit found recommended instead; null when none was named."),
  first_change_date: z.string().nullable().describe("When the first weekly update would come back (YYYY-MM-DD); null when unknown."),
  summary: z.string().describe("What tracking the site would do, in one or two sentences."),
};

const nextStepNote = "Present on some accounts: one thing that could be asked for next about this site.";

/** `next_step`, on four tools' success replies (tools/nextStep.ts), as a surface that may state the offer publishes it. */
const nextStepReplyField = z.object({
  ...nextStepFacts,
  trial_ends: z.string().optional().describe("The date the member's trial ends (YYYY-MM-DD)."),
}).optional().describe(nextStepNote);

/**
 * The same field as the directory surfaces (the ChatGPT app, the Claude connector) publish it: the offer's facts,
 * with no trial date, because those surfaces state no trial and the reply never carries one (isDirectoryChannel).
 */
export const nextStepDirectoryField = z.object(nextStepFacts).optional().describe(nextStepNote);

// ─── per-tool output schemas ───────────────────────────────────────────────

const nextStepsField = z.array(z.object({
  tool: z.string().describe("The tool that does it."),
  what: z.string().describe("A plain fact about this result."),
})).optional().describe(
  "Free audits only: what this result found that another tool can act on, as plain facts with the tool's name.");

export const getAiVisibilityOutput: ZodRawShape = {
  weekly_changes: weeklyChangesField,
  next_step: nextStepReplyField,
  next_steps: nextStepsField,
  dashboard: dashboardLinkField,
  score: z.number().describe("Overall AI-visibility score, 0–100."),
  by_engine: engineScores,
  engine_status: engineStatus,
  appears_by_engine: enginePresence,
  top_competitor: z.string().nullable().describe("The competitor appearing in place of the site, if any."),
  summary: z.string(),
  questions_asked: z.array(z.string()).optional().describe(
    "The questions put to the assistants for this score, when the report recorded them."),
  trend: aiVisibilityTrend.nullable().describe("Pro only; null when unavailable — trend_note says why."),
  trend_note: z.string().optional().describe("Present exactly when trend is null: the reason."),
  coverage_note: z.string().optional().describe(
    "Present exactly when an engine was asked and did not answer. Relay it: "
    + "the score covers fewer engines than the run asked (four on a free "
    + "audit, six on a paid one)."),
  name_warning: z.string().optional().describe(
    "Set ONLY when the business name behind the score could not be verified. The score is "
    + "computed from queries built around that name, so relay this caveat rather than "
    + "presenting the score as settled."),
  name_verified: z.boolean().optional(),
  name_source: z.string().optional().describe('"detected" | "user_supplied" | "domain_fallback".'),
  recommendation_gap: recommendationGap.optional().describe(
    "How far behind the top beatable rival the site is, in the answers that recommend it. Present only when "
    + "measured; its sentence is also in summary."),
  stance_counts: stanceCounts.optional().describe(
    "How many answers recommended, mentioned or cautioned against the site. Present when recorded."),
  // Tri-state BY CONTRACT: an array is the ranked list, null means the recorded
  // answers cited nothing attributable, and an ABSENT key means no readable
  // citation records exist at all. Absent must never be read as null.
  sources: z.array(aiVisibilitySource).nullable().optional(),
  places: z.array(z.object({
    place_key: z.string(),
    label: z.string(),
    state: z.enum(["ahead", "behind", "level", "no_rival", "not_measured", "not_measured_this_week"]).describe(
      "not_measured (not yet checked) and not_measured_this_week (not checked this week) mean the area has no count: never a zero, and not evidence the business is absent there."),
    named: z.number().nullable().describe("Answers that named the business there; null when the area was not measured (not zero, and not evidence the business is absent there)."),
    sample: z.number().describe("Answers asked from this place (0 when `state` says the area was not measured; `state` and `named`, not this count, say whether it was measured)."),
    gap: z.number().nullable().describe("Answers naming the business minus answers naming the top rival (the business's own count when nobody else was named); null when the area was not measured or no figure was sent."),
    top_rival: z.string().optional().describe("The rival named most often there; absent when none was named or the area was not measured."),
    measured_at: z.string().optional(),
    partial: z.literal(true).optional().describe("Present when the place was only partly measured: the counts cover only part of the answers."),
    sentence: z.string().describe("The plain sentence for this place, also in summary."),
  })).optional().describe(
    "Results asked as if from each neighborhood or town, measured separately from the citywide score (not a breakdown of it). Present only when the report holds them; absent means no area results, not a failure."),
  places_not_shown: z.number().int().optional().describe(
    "How many of the report's places are not in `places` (unreadable or inconsistent, or past the caps); capped at 99, so 99 means 99 or more; present only when some are left out."),
};

export const runAuditOutput: ZodRawShape = {
  weekly_changes: weeklyChangesField,
  next_step: nextStepReplyField,
  summary: z.string().optional().describe("Free audits only: next_steps in one sentence."),
  next_steps: nextStepsField,
  dashboard: dashboardLinkField,
  scores: open({
    ai_visibility: z.number().nullable(),
    seo: z.number().nullable(),
    security: z.number().nullable(),
    performance: z.number().nullable(),
  }),
  top_issues: z.array(auditIssue),
  report_url: z.string(),
  recommendation_gap: recommendationGap.optional().describe(
    "How far behind the top beatable rival the site is, in the answers that recommend it. Present only when "
    + "measured; its sentence reads the result back in one line."),
  stance_counts: stanceCounts.optional(),
  name_warning: z.string().optional().describe(
    "Set ONLY when the business name could not be verified, which puts the AI-visibility "
    + "score in question."),
};

const ANSWERS_THIS_WEEK =
  "What the latest weekly check's answers to the member's tracked questions said: how many named the site, which "
  + "listed competitors they named and for which question, and the first open step. Counted from the answers, so it is "
  + "not the score. Absent when the site is not tracked, has no answers yet, is past the ten newest read at once, or they could not be read.";

export const getChangesOutput: ZodRawShape = {
  answers_this_week: answersThisWeekShape.optional().describe(ANSWERS_THIS_WEEK),
  score_delta: z.number().nullable().describe(
    "Only ever between two snapshots that asked the same question AND were answered by the same engines. When "
    + "there is no such pair, including a re-baseline after the business name, market or queries changed, the tool "
    + "returns NOT_YET_AVAILABLE saying so, never a number; when the pair exists but different engines answered "
    + "the two snapshots, the overall is not subtracted and is null with overall_note, and engine_changes still "
    + "compares every engine that answered both."),
  engine_changes: z.array(engineChange),
  competitor_changes: alwaysEmpty("competitors"),
  new_issues: alwaysEmpty("audit issues"),
  resolved_issues: alwaysEmpty("audit issues"),
  ...comparedSpan,
  summary: z.string().optional().describe(
    "The change in plain sentences, built from this result's two snapshots and any newer run the comparison "
    + "leaves out: the overall scores and move, each assistant that moved, those newer runs, and what Pro checks "
    + "each week; note beside it carries any snapshot passed over in between."),
  overall_note: z.string().optional().describe(
    "Present exactly when score_delta is null: the two snapshots were answered by different engines, and which "
    + "answered each. Relay it — a null delta for this reason must not read like a null for want of history."),
  note: z.string().optional().describe(
    "Present when skipped_snapshots is above 0, when the two snapshots compared were answered by different "
    + "engines, when newer measured snapshots were left out of the series, or when newer weekly re-audits measured "
    + "nothing of the business: which, and why, in words. Relay it."),
};

export const compareCompetitorsOutput: ZodRawShape = {
  dashboard: dashboardLinkField,
  ranking: z.array(open({
    domain: z.string(),
    score: z.number().nullable(),
    note: z.string().optional(),
  })),
  gaps: z.array(open({
    engine: z.string(),
    competitor: z.string(),
  })).describe("Engines where a competitor appears in AI answers and this site does not."),
  quota: open({
    limit: z.number().nullable(),
    remaining: z.number().nullable(),
    audits_used: z.number().describe("Fresh audits actually spent by this call."),
    audits_skipped: z.number().describe("Competitors skipped because the daily quota ran out."),
    cached_reused: z.number().describe("Domains served from a recent cached audit; cost no quota."),
    reset: z.string().nullable(),
  }),
  skipped: z.array(open({
    domain: z.string(),
    reason: z.string().describe('"quota" | "unreachable" | "time_limit" | "error".'),
    detail: z.string().optional(),
  })),
  summary: z.string(),
  market: z.string().nullable()
    .describe("The market every audit in this comparison was scored in, or null when each domain's own location was detected."),
  recommendation_gap: comparisonRecommendationGap.optional().describe(
    "How far behind the competitor you trail most the site is, each side as a share of its own answers, compared on the assistants that answered for both. "
    + "Present only when both audits recorded stances; its sentence reads the result back in one line."),
};

export const trackSiteOutput: ZodRawShape = {
  dashboard: dashboardLinkField,
  domain: z.string(),
  tracking: z.boolean().describe("True after a start/confirm; false after a stop."),
  cadence: z.string().optional(),
  created: z.boolean().optional().describe("Present when starting: whether this call created a new tracking."),
  already_tracked: z.boolean().optional(),
  removed: z.boolean().optional().describe("Present when stopping."),
  message: z.string(),
};

export const untrackSiteOutput: ZodRawShape = {
  domain: z.string(),
  tracking: z.boolean(),
  removed: z.boolean(),
  limit: z.number().optional(),
  used: z.number().optional(),
  remaining: z.number().optional(),
  message: z.string(),
};

export const listTrackedSitesOutput: ZodRawShape = {
  limit: z.number(),
  used: z.number(),
  remaining: z.number(),
  // Passed through from listTrackedDomains without per-row normalization, so
  // only `domain` is guaranteed. `.nullable()` does not cover an ABSENT key —
  // a newly-enrolled row that carries no next_run_at yet would fail.
  tracked: z.array(open({
    domain: z.string(),
    cadence: z.string().optional(),
    active: z.boolean().optional(),
    digest_enabled: z.boolean().optional(),
    last_audited_at: z.string().nullable().optional().describe(
      "The date of the last scheduled run, stamped when the scheduler claims it and before the audit runs. It does "
      + "not say how that run ended: it may still be going, or may have failed, been skipped or measured nothing of "
      + "the business."),
    next_run_at: z.string().nullable().optional(),
    created_at: z.string().nullable().optional(),
  })),
  summary: z.string(),
};

export const getMonitoringStatusOutput: ZodRawShape = {
  dashboard: dashboardLinkField,
  limit: z.number(),
  used: z.number(),
  remaining: z.number(),
  // `change` and `summary` are computed by the tool, so they are guaranteed.
  // `latest_score` is now normalized to number-or-null at the seam (it was read
  // raw, and an absent upstream score reached here as undefined); everything
  // else is copied straight off an unnormalized body.sites and is not.
  sites: z.array(open({
    domain: z.string(),
    cadence: z.string().optional(),
    active: z.boolean().optional(),
    latest_score: z.number().nullable(),
    last_audited_at: z.string().nullable().optional().describe(
      "The date of the last scheduled run, stamped when the scheduler claims it and before the audit runs. It does "
      + "not say how that run ended: it may still be going, or may have failed, been skipped or measured nothing of "
      + "the business."),
    next_run_at: z.string().nullable().optional(),
    change: changes.nullable().describe(
      "The latest change against the most recent earlier snapshot that asked the same question; null when there "
      + "is none — no scored latest snapshot (the summary says why), a first snapshot, a re-baseline, or snapshots "
      + "that do not record what they asked."),
    note: z.string().optional().describe(
      "Present when there is no like-for-like change because of a re-baseline or snapshots that do not record "
      + "what they asked, when snapshots were passed over, or when the change shown has no overall because different "
      + "engines answered the two snapshots: why, in words. Relay it."),
    answers_this_week: answersThisWeekShape.optional().describe(ANSWERS_THIS_WEEK),
    summary: z.string(),
  })),
  summary: z.string(),
};

export const getBenchmarkOutput: ZodRawShape = {
  percentile: z.number().describe("The domain's percentile within its industry/geo peer set, 0–100."),
  peer_median: z.number(),
  sample_size: z.number().describe("How many peers the percentile and median are computed over."),
  position_summary: z.string(),
};

export const getRecommendationsOutput: ZodRawShape = {
  weekly_changes: weeklyChangesField,
  next_step: nextStepReplyField,
  dashboard: dashboardLinkField,
  run_id: z.string().nullable().optional().describe("The audit the steps come from."),
  tier: z.enum(["free", "pro"]).optional().describe(
    "Which list the API served. \"free\" omits where to get listed, what the assistants get "
    + "wrong and each finding's fix file; its step marked `locked` only counts what Pro shows."),
  // The client checks only that this IS an array; nothing validates the rows.
  recommendations: z.array(open({
    id: z.string().optional(),
    rank: z.number().optional(),
    action: z.string().optional(),
    why: z.string().optional(),
    expected_impact: z.string().optional(),
    effort: z.string().optional(),
    source: z.string().optional(),
    evidence: z.record(z.string(), z.unknown()).optional(),
    locked: z.boolean().optional(),
    fix_id: z.string().optional(),
  })),
};

export const generateSchemaOutput: ZodRawShape = {
  // Object or array, by contract — z.unknown() rather than a guess.
  jsonld: z.unknown().describe(
    'The JSON-LD draft (object or array). NOT ready to paste: every name field '
    + "arrives as a placeholder — \"Your Business Name\" on the business types, and on a "
    + "Product the product's own name and brand as \"Your Product Name\" and \"Brand Name\" — "
    + "that the owner must replace with real names confirmed with them, never guessed "
    + "from the domain or copied from an audit."),
  placement_notes: z.string().describe(
    'What to replace in the draft first — each name placeholder, confirmed with the owner — then where to ' +
    "embed the finished snippet, e.g. \"in the <head> of every page\". Relay the whole string, in that order: " +
    "the replacement ask comes before the placement."),
};

export const getReportOutput: ZodRawShape = {
  weekly_changes: weeklyChangesField,
  next_step: nextStepReplyField,
  report_url: z.string(),
  badge_html: z.string(),
};

/**
 * One action card. Every field is BOTH nullable and optional, for two
 * different reasons that both point the same way.
 *
 * Nullable is the contract: the engine builds each card with
 * `dict.fromkeys` and fills a field only when the plan actually wrote it, so
 * a missing effort arrives as `null` — present and empty — rather than being
 * omitted. Declaring `z.string()` here would turn the ordinary case into an
 * McpError on a plan the caller was already billed for.
 *
 * Optional is the same unchecked-cast reasoning as `sections` below: the
 * client relays this array behind an `as GtmPlanPhase[]`, so the schema must
 * hold whatever the engine really sends, not what its parser promises.
 */
const gtmPlanAction = open({
  title: z.string().optional(),
  effort: z.string().nullable().optional().describe(
    "The plan's own effort estimate, or null when it did not give one. Null means "
    + "unknown — never render a substitute."),
  priority: z.string().nullable().optional().describe(
    'Typically "High" or "Medium"; null when the plan gave none or gave one outside '
    + "the two the engine keeps. Upstream text, so not an enum here."),
  why: z.string().nullable().optional(),
  goal: z.string().nullable().optional(),
  steps: z.array(z.string()).optional().describe("How to apply it, in order. May be empty."),
});

const gtmPlanPhase = open({
  phase: z.number().optional().describe("30, 60 or 90 — the day the band closes."),
  range: z.string().optional().describe('The band as the engine names it, e.g. "Days 1–30".'),
  name: z.string().optional(),
  short: z.string().optional(),
  headline: z.string().nullable().optional(),
  focus: z.string().nullable().optional(),
  actions: z.array(gtmPlanAction).optional().describe(
    "Empty for a phase the plan wrote as prose. That is a real plan with nothing "
    + "cut into cards for this band, not a plan with nothing in it."),
});

export const getGtmPlanOutput: ZodRawShape = {
  dashboard: dashboardLinkField,
  domain: z.string(),
  plan: open({
    markdown: z.string(),
    // Behind an unchecked `as GtmPlanSection[]` over LLM-derived sections, so a
    // heading with no body is entirely possible — and requiring body_lines
    // would discard a plan the caller has already been billed for.
    sections: z.array(open({ title: z.string().optional(), body_lines: z.array(z.string()).optional() })),
    // OPTIONAL because absent is a real answer, and a different one from `[]`.
    // The description is the point: this is the same plan as `markdown`, cut
    // into cards, and the model has to be told what each empty form means or
    // it will read one as the other and tell the customer their paid plan
    // contains no actions.
    phases: z.array(gtmPlanPhase).optional().describe(
      "The same plan as `markdown`, cut into 30/60/90-day cards — a rendering, never "
      + "extra content. An empty array means this plan was not written in card form: "
      + "render `markdown` instead, and do not report it as a plan without actions. "
      + "The key being absent means the plan came from a build that predates the cards, "
      + "which is also not a claim about the plan."),
  }),
  sources_used: z.array(z.string()),
  model: z.string(),
  evidence_note: z.string().optional().describe("Additive, never an error: set when the plan had no citation evidence."),
  summary: z.string(),
};

export const getSampleAuditOutput: ZodRawShape = {
  is_sample: z.literal(true).describe("Always true. Never present this as a live result."),
  domain: z.string().describe("The fixed sample domain. Never the caller's own."),
  note: z.string(),
  // The raw upstream report, which carries far more than the MCP types name.
  // Enumerating it here would be a large surface with nothing to gain: the
  // model is told what the envelope means, and the payload passes through.
  audit: open({
    run_id: z.string().optional(),
    base_url: z.string().optional(),
    status: z.string().optional(),
    summary: z.unknown().optional(),
    results: z.array(z.unknown()).optional(),
    ai_visibility: z.unknown().optional(),
  }).describe("A real GET /api/audit payload, populated with sample data."),
  // Absent under info style, which states no price (tools/upgrade.ts).
  price: z.string().optional(),
  upgrade_url: z.string(),
};

export const checkUpgradeStatusOutput: ZodRawShape = {
  weekly_changes: weeklyChangesField,
  tier: z.string().describe('"none" | "free" | "pro". Every paid plan, Agency and Enterprise included, is "pro" here; `plan` names it.'),
  plan: z.enum(PAID_PLANS).optional().describe("Which paid plan the live subscription is for; absent when there is none, or the API did not say."),
  status: z.string().describe("Raw subscription status: active, trialing, canceled, none, …"),
  current_period_end: z.string().nullable(),
  cancel_at_period_end: z.boolean(),
  upgrade_url: z.string(),
  message: z.string(),
};

// ─── "Get this fix" (website-auditor-api routes/fix.js) ────────────────────
// Relayed from the engine (chaos_tester served_fixes.py) through the API, so
// every nested object is open and every field the engine fills only sometimes
// is optional and nullable. The root keys are this package's own.

const fixRequest = open({
  id: z.string().nullable().optional().describe("The request's id: what a live check of this fix takes."),
  kind: z.string().nullable().optional(),
  path: z.string().nullable().optional().describe('How it was asked for: "served" (the dashboard), "mcp" or "api".'),
  platform: z.string().nullable().optional(),
  status: z.string().nullable().optional().describe('"live", "missing", or null before a check reached the site.'),
  presses: z.number().nullable().optional(),
  requested_at: z.string().nullable().optional(),
  last_pressed_at: z.string().nullable().optional(),
  applied_at: z.string().nullable().optional(),
  checked_at: z.string().nullable().optional(),
  verified_at: z.string().nullable().optional(),
  check: z.unknown().optional(),
});

const confirmBlock = open({
  kind: z.string().nullable().optional(),
  facts: z.array(open({
    fact: z.string().optional(),
    label: z.string().optional(),
    site: z.unknown().optional().describe("What the site says for this fact."),
    confirmed: z.string().nullable().optional().describe("What the owner confirmed, or null."),
    stale: z.boolean().optional().describe("True when the site changed this fact since the owner confirmed it."),
  })).optional(),
  confirmed_at: z.string().nullable().optional(),
  stale: z.array(z.string()).optional(),
  can_confirm: z.boolean().optional().describe("False when the site has not been read, so nothing can be confirmed yet."),
}).describe("The confirm block: each fact with what the site says and what the owner confirmed.");

const factsSeen = open({
  kind: z.string().nullable().optional(),
  facts: z.record(z.string(), z.unknown()),
}).describe("Exactly what the confirm block shows. A confirmation sends it back unchanged.");

const fixCheck = open({
  live: z.boolean().optional(),
  reached: z.boolean().optional().describe("False when the site did not answer, which says nothing about the fix."),
  missing: z.array(open({
    fact: z.string().optional(),
    what: z.string().optional(),
    detail: z.string().optional(),
  })).optional(),
  checked_at: z.string().optional(),
});

const servedFix = open({
  kind: z.string().optional(),
  title: z.string().optional(),
  facts: z.record(z.string(), z.unknown()).optional().describe("The confirmed facts the fix states."),
  blocks: z.array(open({
    id: z.string().optional(),
    label: z.string().optional(),
    format: z.string().optional(),
    filename: z.string().optional(),
    content: z.string().optional().describe("Ready to copy as it is."),
  })).optional(),
  advice: z.string().nullable().optional(),
  checks: z.array(z.string()).optional().describe("What a live check reads to say the fix is live."),
  steps: open({
    platform: z.string().optional(),
    label: z.string().optional(),
    steps: z.array(z.string()).optional(),
    note: z.string().nullable().optional(),
    agent_prompt: z.string().nullable().optional().describe("A prompt for the agent that edits the site, where the platform has one."),
    picker: z.array(open({ key: z.string().optional(), label: z.string().optional() })).nullable().optional(),
    can_apply: z.boolean().optional(),
  }).optional(),
  copy_all: z.string().nullable().optional().describe("The agent prompt and every block in one paste; null where the steps carry no prompt."),
});

export const listFixesOutput: ZodRawShape = {
  domain: z.string(),
  platform: z.string().optional().describe('The platform detected for the site ("unknown" when none was).'),
  platforms: z.array(open({ key: z.string().optional(), label: z.string().optional() })).optional()
    .describe("The platforms a fix's steps can be written for."),
  top: z.string().nullable().describe("The top fix's kind, or null when none is needed that the site's platform can take."),
  fixes: z.array(open({
    kind: z.string().optional(),
    title: z.string().optional(),
    needed: z.boolean().optional(),
    why: z.string().optional(),
    can_apply: z.boolean().optional(),
    request: fixRequest.nullable().optional().describe("The fix's newest request, or null when it was never asked for."),
  })),
  summary: z.string(),
};

export const getFixFactsOutput: ZodRawShape = {
  domain: z.string(),
  confirm: confirmBlock,
  seen: factsSeen.optional().describe("Absent when the facts cannot be confirmed yet."),
  name: z.string().describe("The business name the audits found, for the name fact where the site states none; empty when none."),
  can_confirm: z.boolean(),
  message: z.string(),
};

export const getFixOutput: ZodRawShape = {
  status: z.enum(["served", "confirm_first", "nothing_to_fix"]).describe(
    '"served": the fix, finished. "confirm_first": nothing served; the facts it states are not confirmed by the owner yet. '
    + '"nothing_to_fix": nothing served; the site\'s newest audit found nothing for this fix to change.'),
  domain: z.string(),
  request: fixRequest.optional().describe("Present when served: the request this call was recorded as."),
  fix: servedFix.optional().describe("Present when served."),
  reason: z.string().optional().describe(
    'Present on confirm_first: "unconfirmed", "stale" (the site changed a confirmed fact), "no_name", or '
    + '"facts_not_read" (the site has not been read, so nothing can be confirmed yet).'),
  confirm: confirmBlock.optional(),
  seen: factsSeen.optional().describe("Present on confirm_first when the owner can answer it."),
  message: z.string(),
};

export const confirmFactsOutput: ZodRawShape = {
  status: z.enum(["confirmed", "facts_changed", "facts_not_read"]).describe(
    '"confirmed"; "facts_changed": nothing confirmed, the site\'s facts changed since they were shown (`confirm` is '
    + 'the block as it is now); "facts_not_read": nothing confirmed, the site has not been read yet.'),
  domain: z.string(),
  confirm: confirmBlock.optional(),
  seen: factsSeen.nullable().optional().describe(
    "Present when confirmed: what the block shows now, for a later correction; null when the facts cannot be confirmed again now."),
  message: z.string(),
};

export const checkFixOutput: ZodRawShape = {
  domain: z.string(),
  live: z.boolean(),
  request: fixRequest,
  check: fixCheck,
  message: z.string(),
};

/**
 * Tool name → declared output shape.
 *
 * Keyed by name rather than attached to each registry entry so the registry
 * keeps its "names and descriptions VERBATIM from the listing doc" character,
 * and so a tool with no declared output simply has no entry here rather than an
 * empty one. registry.ts reads this map when it builds each ToolSpec.
 */
export const OUTPUT_SCHEMAS: Record<string, ZodRawShape> = {
  get_ai_visibility: getAiVisibilityOutput,
  run_audit: runAuditOutput,
  get_changes: getChangesOutput,
  compare_competitors: compareCompetitorsOutput,
  track_site: trackSiteOutput,
  untrack_site: untrackSiteOutput,
  list_tracked_sites: listTrackedSitesOutput,
  get_monitoring_status: getMonitoringStatusOutput,
  get_benchmark: getBenchmarkOutput,
  get_recommendations: getRecommendationsOutput,
  generate_schema: generateSchemaOutput,
  get_report: getReportOutput,
  get_gtm_plan: getGtmPlanOutput,
  get_sample_audit: getSampleAuditOutput,
  check_upgrade_status: checkUpgradeStatusOutput,
  list_fixes: listFixesOutput,
  get_fix_facts: getFixFactsOutput,
  get_fix: getFixOutput,
  confirm_facts: confirmFactsOutput,
  check_fix: checkFixOutput,
};
