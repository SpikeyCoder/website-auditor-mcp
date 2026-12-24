/**
 * get_monitoring_status [Pro]
 *
 * The end-user's in-client monitoring view (distinct from the ops dashboard):
 * for each tracked domain, its latest AI-visibility score, the date of its last
 * scheduled run (last_audited_at, stamped when the scheduler claims it) and when
 * the next one runs, and the most recent like-for-like change: against the
 * latest earlier snapshot that asked the same question (sameQuestion in
 * mappers.ts), or, when there is none, a note or the summary saying why.
 * Read-only; reads the snapshots the scheduler writes. Compact, glanceable.
 */
import type { Changes, DashboardLink, MonitoringSite, MonitoringSnapshot } from "../api/types.js";
import { computeChanges, day, movement, questionDifference, sameQuestion, toQuestion } from "../api/mappers.js";
import { dashboardLink, dashboardField, withDashboardNote } from "./dashboardLink.js";
import { readAnswers, sayAnswers, type AnswersThisWeek } from "./answersThisWeek.js";
import { gateProTool, fromApiError, ok, type ToolDeps, type ToolResult } from "./context.js";

export interface MonitoringStatusSite {
  domain: string;
  cadence: string;
  active: boolean;
  latest_score: number | null;
  last_audited_at: string | null;
  next_run_at: string | null;
  /** The latest like-for-like change, or null when there is none to show. */
  change: Changes | null;
  /** Present when there is no like-for-like change for a reason worth saying, or snapshots were passed over. */
  note?: string;
  /** What the week's answers said; absent when it could not be read or there are none yet. */
  answers_this_week?: AnswersThisWeek;
  summary: string;
}

/**
 * A described site and its parts, so a second tool can use the pieces without
 * parsing prose. `site` is what get_monitoring_status publishes (summary =
 * headline, then the older-score caveat, then `rest`); the parts are not published.
 */
export interface SiteParts {
  site: MonitoringStatusSite;
  /** The first sentence: the score and its change since a date, or why there is no score. */
  headline: string;
  /** "That score is from X; the scheduled run on Y has stored no measured snapshot.", or "". */
  olderCaveat: string;
  /** Any sentence after the headline in an unscored site's summary. */
  rest: string;
  /** The score is older than the last run: not a settled "no change". */
  stale: boolean;
}

export interface GetMonitoringStatusResult {
  /** Pro only: the member's dashboard. */
  dashboard?: DashboardLink;
  limit: number;
  used: number;
  remaining: number;
  sites: MonitoringStatusSite[];
  summary: string;
}

function num(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

const NOT_RECORDED =
  "These snapshots do not record what each audit asked the assistants, so no like-for-like change can be shown.";

/**
 * The change a site can show, and why when it can show none.
 *
 * THE KEYS ARE CHECKED HERE TOO. The API returns as `previous` only a snapshot
 * that asked what `latest` asked, but a build of it from before that rule
 * returns the snapshot just before, whatever it asked, and a delta across a
 * change of question is exactly what must not reach a summary. So a pair this
 * cannot confirm is not subtracted, whichever API sent it.
 *
 * AND THE QUESTIONS ARE READ DEFENSIVELY. The client passes this payload through
 * unnormalized, and one malformed question field used to throw inside the
 * wording below and fail the whole tool, healthy sites included.
 */
function assess(
  latest: MonitoringSnapshot,
  latestScore: number,
  site: MonitoringSite,
): { change: Changes | null; label: string; note?: string } {
  const previous = site.previous;
  const comparison = site.comparison ?? null;
  const latestQuestion = toQuestion(latest.question);
  const previousQuestion = toQuestion(previous?.question);

  if (previous && sameQuestion({ question: latestQuestion }, { question: previousQuestion })) {
    const change: Changes = {
      ...computeChanges(
        { score: latestScore, by_engine: mapEngines(latest.by_engine) },
        { score: num(previous.score), by_engine: mapEngines(previous.by_engine) },
      ),
      from_captured_at: previous.captured_at,
      to_captured_at: latest.captured_at,
    };
    const skipped = comparison?.status === "compared" && typeof comparison.skipped_snapshots === "number"
      ? comparison.skipped_snapshots
      : 0;
    // NO OVERALL TO NAME when different engines answered the two snapshots
    // (computeChanges' same-engines rule): `movement(null)` reads null as
    // 0 and would publish "unchanged since 2026-09-03" beside a change
    // object whose engine deltas are the real signal. The label says what is
    // shown instead, and the note below says why, naming the engines.
    const label = change.score_delta === null
      ? `per-engine changes only since ${day(previous.captured_at)}`
      : `${movement(change.score_delta)} since ${day(previous.captured_at)}`;
    const notes: string[] = [];
    if (change.score_delta === null) notes.push(change.overall_note!);
    if (skipped > 0) {
      change.skipped_snapshots = skipped;
      // The API sends how many were passed over, not why, so both reasons are named.
      notes.push(`Compared with ${day(previous.captured_at)}, the most recent snapshot that asked the same question; `
        + `passed over in between: ${skipped} ${skipped === 1 ? "snapshot" : "snapshots"} that asked a different `
        + "question or did not record what was asked.");
    }
    if (!notes.length) return { change, label };
    return { change, label, note: notes.join(" ") };
  }

  // Only a latest snapshot that recorded its question can start a series again;
  // whatever a comparison says about one that did not, nothing is known to have
  // changed.
  if (comparison?.status === "rebaselined" && latestQuestion?.key) {
    const priorQuestion = toQuestion(comparison.prior?.question);
    const why = priorQuestion?.key
      ? `it asked about ${questionDifference(latestQuestion, priorQuestion)}, compared with the snapshot on `
        + `${day(comparison.prior?.captured_at)}, and no earlier snapshot asked the same question`
      : "the snapshots before it do not record what they asked";
    return {
      change: null,
      label: `re-baselined on ${day(latest.captured_at)}; no like-for-like change yet`,
      note: `Re-baselined on ${day(latest.captured_at)}: ${why}, so there is no like-for-like change yet.`,
    };
  }

  if (previous && previousQuestion?.key && latestQuestion?.key) {
    return {
      change: null,
      label: "no like-for-like change yet",
      note: `The previous snapshot, on ${day(previous.captured_at)}, asked about `
        + `${questionDifference(previousQuestion, latestQuestion)}, so no like-for-like change can be shown.`,
    };
  }

  if (previous || comparison?.status === "not_recorded" || comparison?.status === "rebaselined") {
    // Say which side recorded nothing: the latest snapshot, or, from an API
    // before the rule, the previous one beside a latest that did record.
    const note = !latestQuestion?.key
      ? "The latest snapshot does not record what it asked the assistants, so no like-for-like change can be shown."
      : previous && !previousQuestion?.key
        ? `The previous snapshot, on ${day(previous.captured_at)}, does not record what it asked the assistants, `
          + "so no like-for-like change can be shown."
        : NOT_RECORDED;
    return { change: null, label: "no like-for-like change yet", note };
  }
  return { change: null, label: "baseline; no change yet" };
}

/**
 * One tracked site as get_monitoring_status words it: its score, the change and
 * why there is none, the note, and the caveats (a score older than the last
 * run, audited-but-unmeasured, not audited yet). `weekly_changes` (weeklyChanges.ts)
 * uses this too, so the two never word a site differently.
 */
export function describeSite(s: MonitoringSite): SiteParts {
  // `s.latest ? s.latest.score : null` was not enough: a latest snapshot
  // that carries no score yields UNDEFINED, not null, and the two are not
  // interchangeable here. The summary says in words why a score is null,
  // so undefined slipped past it into "AI visibility undefined/100", and
  // the declared output schema — which types this as a number-or-null —
  // rejected the whole successful call.
  const latestScore = typeof s.latest?.score === "number" ? s.latest.score : null;
  const base = {
    domain: s.domain,
    cadence: s.cadence,
    active: s.active,
    latest_score: latestScore,
    last_audited_at: s.last_audited_at,
    next_run_at: s.next_run_at,
  };
  if (!s.latest || latestScore === null) {
    // AUDITED IS NOT "NOT AUDITED". A domain with no latest score may have
    // been audited all the same: its snapshots all measured nothing of the
    // business (weekly re-audits of a name invented from the hostname), or
    // an older API sent a latest snapshot without a score. Calling either
    // never audited sat beside the date of its last audit. Nor is every
    // claimed run an audit: the scheduler stamps last_audited_at when it
    // claims the domain, before the audit runs, fails, or is skipped (a
    // login-gated per-account page, which enrollment now refuses, or a claim
    // it could not confirm), so that case names the run, not an audit.
    // It says when a run stores no snapshot instead of guessing whether this
    // one is still going: nothing bounds how long a run takes after its stamp
    // (the batch size can be raised, and a batch goes on after its request
    // ends at 300 s), so a window for "may still be running" is wrong for
    // some batch, and one sentence has to hold at any age.
    const n = s.snapshots_count ?? 0;
    let headline: string;
    let rest = "";
    if (s.latest) {
      headline = `${s.domain}: its latest snapshot, on ${day(s.latest.captured_at)}, has no score.`;
    } else if (n > 0) {
      headline = `${s.domain}: audited, but ${n === 1 ? "its one snapshot did not measure" : `none of its ${n} snapshots measured`} the business, so there is no score.`;
    } else if (s.last_audited_at) {
      headline = `${s.domain}: its scheduled run on ${day(s.last_audited_at)} has stored no snapshot, so there is no score.`;
      rest = "A run stores none while it is still going, if it fails, or if it is skipped.";
    } else {
      headline = `${s.domain}: not audited yet — the first scheduled run will set a baseline.`;
    }
    return {
      site: { ...base, change: null, summary: rest ? `${headline} ${rest}` : headline },
      headline, olderCaveat: "", rest, stale: false,
    };
  }
  const { change, label, note } = assess(s.latest, latestScore, s);
  // A SCORE OLDER THAN THE LAST RUN. The scheduler stamps last_audited_at
  // when it claims a run, before that run can store a snapshot, and a
  // measured weekly re-audit always joins the series, so a latest score
  // captured before the stamp means that run has stored no measured
  // snapshot: it is still going, failed, was skipped, or measured nothing of
  // the business. The score stays, with its date and that run named, rather
  // than read as current.
  const claimed = Date.parse(s.last_audited_at ?? "");
  const captured = Date.parse(s.latest.captured_at);
  const older = Number.isFinite(claimed) && Number.isFinite(captured) && claimed > captured
    ? `That score is from ${day(s.latest.captured_at)}; the scheduled run on ${day(s.last_audited_at)} has stored no measured snapshot.`
    : "";
  const headline = `${s.domain}: AI visibility ${latestScore}/100 (${label}).`;
  return {
    site: {
      ...base,
      change,
      ...(note ? { note } : {}),
      summary: older ? `${headline} ${older}` : headline,
    },
    headline, olderCaveat: older, rest: "", stale: older !== "",
  };
}

export async function getMonitoringStatus(
  _args: Record<string, never>,
  deps: ToolDeps,
): Promise<ToolResult<GetMonitoringStatusResult>> {
  const gate = await gateProTool(deps);
  if (gate) return gate;

  try {
    const [status, answers] = await Promise.all([deps.client.getMonitoringStatus(), readAnswers(deps)]);
    const sites: MonitoringStatusSite[] = status.sites.map((x) => {
      const site = describeSite(x).site;
      const week = answers.of(x.domain);
      return week ? { ...site, answers_this_week: week, summary: `${site.summary} ${sayAnswers(week)}` } : site;
    });

    const summary =
      status.used === 0
        ? "No sites are being monitored yet. Use track_site to start weekly monitoring."
        : `Monitoring ${status.used} of ${status.limit} site(s); ${status.remaining} slot(s) free.`
          + (answers.more > 0 ? ` What the week's answers said is read for the ${status.used - answers.more} newest sites; the member's dashboard has the other ${answers.more}.` : "");

    // The list is already in hand, so the link makes no read of its own.
    const active = status.sites.filter((s) => s.active !== false).map((s) => s.domain);
    const link = await dashboardLink(deps, "get_monitoring_status", undefined, { tracked: active });
    return ok({
      limit: status.limit, used: status.used, remaining: status.remaining, sites,
      // With nothing active the summary already says to start tracking; the
      // note stays in `dashboard.note` rather than repeating it.
      summary: active.length > 0 ? withDashboardNote(summary, link) : summary,
      ...dashboardField(link),
    });
  } catch (e) {
    return fromApiError(e, deps.config, deps.transport, deps.authVia);
  }
}

/** Per-engine scores for the delta computation, NULLS PRESERVED.
 *
 * This used to `num()` them to zero, which is the same "untested is a zero"
 * mistake one layer along: a Claude outage in a scheduled snapshot became
 * {from: 55, to: 0, delta: -55} — a 55-point crash that did not happen,
 * published to a paying customer. computeChanges now skips an engine missing
 * on either side, and coercing here would route straight around that guard.
 */
export function mapEngines(by: MonitoringSnapshot["by_engine"]): Record<string, number | null> {
  // The keyed two too: a paid audit pools its overall
  // over six, and computeChanges refuses the overall only when it can see the
  // engine sets differ. Absent (an API from before it sent them) reads null.
  return {
    chatgpt: by.chatgpt,
    perplexity: by.perplexity,
    claude: by.claude,
    gemini: by.gemini,
    google_ai_overviews: by.google_ai_overviews ?? null,
    copilot: by.copilot ?? null,
  };
}
