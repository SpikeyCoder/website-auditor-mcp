/**
 * TypeScript shapes for the REAL website-auditor-api responses and the tool
 * return shapes defined in the listing-and-tools doc.
 *
 * The `AuditReport` mirrors chaos_tester's `TestRun.to_dict()` (returned as the
 * `audit` field of `GET /api/audit`), including the `ai_visibility` block from
 * modules/ai_visibility.py. Only the fields the MCP actually reads are typed;
 * the raw JSON is preserved separately on the client response.
 */

// ─── Upstream report shapes (from website-auditor-api / chaos_tester) ──────

export type TestStatus = "passed" | "failed" | "warning" | "skipped" | "error";
export type Severity = "critical" | "high" | "medium" | "low" | "info";

export interface TestResult {
  test_id: string;
  module: string; // availability | links | forms | chaos | auth | security | performance | ai_visibility
  name: string;
  description: string;
  status: TestStatus;
  severity: Severity;
  url: string;
  details: string;
  recommendation: string;
  [key: string]: unknown;
}

export interface AuditSummaryBlock {
  total: number;
  passed: number;
  failed: number;
  warnings: number;
  errors: number;
  pass_rate: number;
}

export interface AiPlatformResult {
  platform: string;
  query: string;
  recommended: string[];
  client_appears: boolean;
  position: number;
  competitors: string[];
  is_simulated?: boolean;
  [key: string]: unknown;
}

export type EngineState = "scored" | "unanswered" | "not_asked";

export interface AiPlatformScore {
  score: number;
  appearances: number;
  /** Queries the provider ANSWERED — the score's denominator, not what was
   *  sent. 0 with `asked` > 0 means the engine was asked and stayed silent. */
  total: number;
  /** Queries SENT to this engine. Arrives through the index signature on older
   *  payloads, so treat it as optional however the shape reads. */
  asked?: number;
  results: AiPlatformResult[];
  [key: string]: unknown;
}

/**
 * One entry of the ranked cited-sources list (chaos_tester #447): a document
 * the AI assistants actually read while answering, deduplicated by domain.
 * `answers` counts answers, not citation entries — one answer citing three
 * pages of a site counts once. `url`/`title` name one representative page;
 * `url` is null when no citation named a directly linkable page (Gemini cites
 * through a grounding redirect, which does not count), and `title` is always
 * "" in that case.
 */
export interface AiVisibilitySource {
  domain: string;
  answers: number;
  /** Fixed order: ChatGPT, Perplexity, Claude, Gemini; others alphabetically after. */
  platforms: string[];
  /** `competitor` rows are context, not placement targets. */
  ownership: "yours" | "competitor" | "third_party";
  url: string | null;
  title: string;
}

/** The `ai_visibility` block. Empty object when the homepage could not load. */
export interface AiVisibilityBlock {
  business_info?: { business_name?: string; sector?: string; industry?: string; location?: string };
  overall_score?: number;
  total_queries?: number;
  total_appearances?: number;
  platform_scores?: Partial<Record<"ChatGPT" | "Perplexity" | "Claude" | "Gemini" | "Google AI Overviews" | "Microsoft Copilot", AiPlatformScore>>;
  queries?: string[];
  is_simulated?: boolean;
  has_api_key?: boolean;
  site_signals?: Record<string, unknown>;
  /**
   * How far behind the top beatable rival the business is, in points of the
   * answers that RECOMMEND it, and how many answers
   * recommended / mentioned / cautioned against it. Optional and
   * `unknown`: a report from before either has neither, and the mappers
   * validate every field before it reaches a result.
   */
  recommendation_gap?: unknown;
  stance_counts?: unknown;
  /** Per-place results (local_places.free_report_payload / dashboard_payload): read by localPlaces (mappers.ts), never passed on as is. */
  places?: unknown;
  /**
   * How the business was identified (chaos_tester #334). Optional because a
   * report produced before that deploy — or replayed from cache — has no such
   * block, and absent must read as "no warning" rather than a crash.
   */
  identification?: {
    confidence?: string;
    identification_sources?: string[];
    /** "detected" | "user_supplied" | "domain_fallback". */
    name_source?: string;
    /** Stricter than confidence: corroborated, or externally verified. */
    name_verified?: boolean;
    /** Actionable text when the name is unverified; "" when it is not. */
    name_warning?: string;
    [key: string]: unknown;
  };
  /**
   * The flattened per-answer table; `citations` carries the raw grounded-source
   * evidence the ranked `sources` list is derived from. Only the fields the
   * MCP reads (or its fixtures pin) are typed; real rows carry more.
   */
  all_results?: Array<{
    platform: string;
    query: string;
    citations?: Array<{ url?: string; title?: string; [key: string]: unknown }>;
    [key: string]: unknown;
  }>;
  /**
   * Ranked cited documents, top ten (chaos_tester #447) — tri-state BY
   * CONTRACT: null means the recorded answers cited nothing attributable, and
   * an ABSENT key means no readable citation records exist at all (the
   * budget-deferral `ai_visibility == {}`, a build predating citation capture,
   * or a server-side ranking failure). Absent must never be read as null.
   */
  sources?: AiVisibilitySource[] | null;
  [key: string]: unknown;
}

export interface AuditReport {
  run_id: string;
  base_url: string;
  environment: string;
  started_at: string;
  finished_at: string;
  duration_s: number;
  status: string;
  summary: AuditSummaryBlock;
  results: TestResult[];
  performance_metrics: Record<string, unknown>;
  ai_visibility: AiVisibilityBlock;
  [key: string]: unknown;
}

// ─── Tool return shapes (from the listing-and-tools doc) ───────────────────

/** Per-engine boolean map (does the site appear on this engine at all). */
export interface EnginePresence {
  /** NULL when the engine was not scored. `false` asserts the engine did not
   *  name the business, which an unmeasured engine cannot support — and
   *  compare_competitors turns that assertion into a reported gap. */
  chatgpt: boolean | null;
  perplexity: boolean | null;
  claude: boolean | null;
  gemini: boolean | null;
  /** The keyed engines: null on a free audit, which never asks them. */
  google_ai_overviews: boolean | null;
  copilot: boolean | null;
}

/**
 * What one snapshot asked the assistants (website-auditor-api migration 034):
 * the business name looked for in their answers, and the queries put to them,
 * which carry the market and the business category in their text. `key` is the
 * API's identity for that question. Two snapshots may be subtracted only when
 * both keys are equal and not null; every other field only explains a change.
 */
export interface SnapshotQuestion {
  /** Null when too little was recorded to compare. */
  key: string | null;
  business_name: string | null;
  /** How the engine found the name: "detected" | "detected_forwarded" | "user_supplied" | "domain_fallback". */
  name_source: string | null;
  /** The market the queries named; "" when they named none. */
  business_location: string | null;
  market_scope: string | null;
  queries: string[] | null;
}

/** One stored AI-visibility measurement, as the history endpoint returns it. */
export interface AiVisibilitySnapshot {
  captured_at: string;
  score: number;
  by_engine: Record<string, number>;
  /** True when the snapshot was produced without live AI queries. */
  is_simulated: boolean;
  /**
   * The surface that wrote it: "scheduled", "scheduled_unmeasured", "extension", or null for an /api/audit run and
   * for any row older than its surface's tag, weekly re-audits from before website-auditor-api #96 among them. The
   * client (historyRows) also reads a source missing from an older API's rows, or one that is not a string, as null.
   */
  source?: string | null;
  /** What it asked. Null or absent when the snapshot recorded nothing about it: it compares with nothing. */
  question?: SnapshotQuestion | null;
  /** The audit run that wrote it, null when the API sent none: how a trend finds the audit it sits under. */
  run_id?: string | null;
}

/**
 * Score movement across one lookback window: the newest snapshot against the
 * oldest in range that asked the same question.
 */
export interface TrendWindow {
  window_days: number;
  from_score: number;
  to_score: number;
  /** The overall move, or null when the two endpoints were answered by
   *  different engines — an overall over a different set of engines is a
   *  different quantity. `overall_note` says which engines answered each. */
  score_delta: number | null;
  engine_changes: EngineChange[];
  /** Snapshots that fell inside this window. */
  snapshots: number;
  /** When the snapshot this window compares against was captured. */
  from_captured_at?: string;
  /** Snapshots in the window that asked a different question or do not record what they asked, so were not compared. */
  skipped_snapshots?: number;
  /** Present exactly when `score_delta` is null: which engines answered each
   *  endpoint, in words. A null window delta for this reason must not read
   *  like a null for want of history. */
  overall_note?: string;
}

/**
 * Historical movement behind the current score (Pro — reads the same
 * ai_visibility_snapshots history that powers get_changes). A window is null
 * when it holds no earlier snapshot that asked the same question as the latest:
 * too few snapshots, or a change of question, and `question_note` says when it
 * was the second.
 */
export interface AiVisibilityTrend {
  change_7d: TrendWindow | null;
  change_30d: TrendWindow | null;
  snapshots_analyzed: number;
  latest_captured_at: string;
  /** Always false: simulated snapshots are left out of the trend. Kept for clients that read it. */
  includes_simulated: boolean;
  /**
   * Present when what the snapshots asked shaped the trend: no earlier snapshot
   * asked the latest one's question, snapshots from the last 30 days asked
   * another or recorded none and were not compared, or the latest records
   * nothing. In words, because a window that is null for a change of question
   * otherwise reads exactly like one that is null for want of history.
   */
  question_note?: string;
}

/** One assistant's share of the gap. `gap_points` is positive when behind. */
export interface RecommendationGapEngine {
  engine: string;
  state: string | null;
  gap_points: number | null;
  you_recommended: number | null;
  rival_recommended: number | null;
  answers: number | null;
}

/**
 * How far behind (positive) or ahead (negative) of the top BEATABLE rival the
 * business is, in points of the answers that recommend it. Present only when
 * the engine measured it; `sentence` is one plain sentence to read back.
 */
export interface RecommendationGap {
  state: "behind" | "level" | "ahead" | "no_rival" | "no_local_rival" | "not_enough_answers";
  /** Null where no gap exists to state: no rival, or not enough answers. Never 0 for those. */
  gap_points: number | null;
  /** Null when no local rival is recommended: a platform is not a beatable rival. */
  rival: string | null;
  rival_recommended: number | null;
  /** Other rivals that tie for the top; one gap, all named. */
  tied_with: string[];
  you_recommended: number | null;
  /** The answers the gap is a share of (one per question, per assistant). */
  answers: number | null;
  per_engine: RecommendationGapEngine[];
  sentence: string;
}

/** How the answers treated the business: counts of answers, one per question per assistant. */
export interface StanceCounts {
  recommended: number;
  mentioned: number;
  cautioned: number;
  /** The rules could not say. Not "negative". */
  unclear: number;
  not_named: number;
  answers: number;
}

/**
 * The member's own dashboard page, added to the success replies of the tools
 * that are about a site (tools/dashboardLink.ts). Present only for Pro.
 */
export interface DashboardLink {
  url: string;
  /** One line naming what the page shows; the same text is in `summary` where a reply has one. */
  note: string;
}

/**
 * `weekly_changes`: what the weekly check found on the member's tracked sites,
 * attached to the replies of the main tools while the account is in a trial
 * (tools/weeklyChanges.ts).
 */
export interface WeeklyChanges {
  /** The sentence or two to relay: what changed, or that nothing did, or that no site is tracked. */
  summary: string;
  /** Whether the account tracks at least one site. */
  tracking: boolean;
  /** When the next weekly check runs, or null when unknown. */
  next_check_at: string | null;
  /** True when `next_check_at` is already past: the check is overdue. */
  next_check_due?: boolean;
  /** At most three tracked sites. */
  sites: WeeklySite[];
}

/**
 * What website-auditor-api's POST /api/mcp/next-step answers when this member should
 * be offered the track-a-competitor step: facts, which tools/nextStep.ts words for
 * the surface. `trial_ends` and `first_change_before_trial_end` are the API's; the
 * directory surfaces never repeat the first.
 */
export interface NextStepFacts {
  kind: "track_competitor";
  site: string;
  competitor: string | null;
  trial_ends: string | null;
  first_change_date: string | null;
  first_change_before_trial_end: boolean;
}

/**
 * `next_step`, on the success replies of run_audit, get_ai_visibility,
 * get_recommendations and get_report for a trialing member who has not tracked a
 * site (tools/nextStep.ts): one offer, about the site the reply is about.
 */
export interface NextStep {
  kind: "track_competitor";
  /** The site the reply is about, which the offer would track. */
  site: string;
  /** A business the member's own audit found recommended instead, or null (the member names one). */
  competitor: string | null;
  /** When the first update would come back (a date, YYYY-MM-DD); null when unknown. */
  first_change_date: string | null;
  /** When the trial ends (a date, YYYY-MM-DD). Absent on the directory surfaces, which state no trial. */
  trial_ends?: string;
  /** The sentence to say: the offer, in words for this surface. */
  summary: string;
}

export interface WeeklySite {
  domain: string;
  latest_score: number | null;
  /** The overall move since `since`; null when there is no like-for-like pair or different engines answered. */
  score_delta: number | null;
  /** Date of the earlier snapshot the move is measured from. */
  since: string | null;
  /** The engines that moved most, at most three. */
  engines: { engine: string; label: string; delta: number }[];
  /** The rest of what get_monitoring_status says about the site: caveats, notes, engine moves. */
  detail?: string;
}

/**
 * One neighborhood / location / service area the business was asked about FROM
 * (per-place results from the engine). `named` of `sample` answers named it there; a place
 * with no answers is `not_measured` (or `not_measured_this_week`) with `named: null` and
 * `sample: 0` — never 0 named. No letter grade: the sample and a plain sentence only.
 */
export interface AiVisibilityPlace {
  place_key: string;
  label: string;
  /**
   * ahead / behind / level (a tie or a small difference) / no_rival (no business
   * other than this one was named there) / not_measured, or not_measured_this_week (a free
   * report whose weekly checks ran out).
   */
  state: "ahead" | "behind" | "level" | "no_rival" | "not_measured" | "not_measured_this_week";
  named: number | null;
  sample: number;
  /** Answers naming the business minus answers naming the top rival there. */
  gap: number | null;
  top_rival?: string;
  measured_at?: string;
  /** True when the place was only partly measured (the engine sets it when the week's checks ran out part-way): the counts are of a part of the answers. */
  partial?: true;
  /** The plain sentence for this place, rebuilt from the checked fields and also folded into the reply's summary. */
  sentence: string;
}

export interface AiVisibility {
  /** Trial accounts only: what the weekly check found on their tracked sites. */
  weekly_changes?: WeeklyChanges;
  /** Pro only, and only on a get_ai_visibility reply: the member's dashboard. */
  dashboard?: DashboardLink;
  score: number;
  /** Per-engine score, or NULL when the engine was not scored. A null is not a
   *  zero: zero means the engine answered and never named the business.
   *  `engine_status` says which of the two non-scored reasons applies. */
  by_engine: {
    chatgpt: number | null; perplexity: number | null;
    claude: number | null; gemini: number | null;
    google_ai_overviews: number | null; copilot: number | null;
  };
  /** Why each engine's score is what it is. */
  engine_status: {
    chatgpt: EngineState; perplexity: EngineState;
    claude: EngineState; gemini: EngineState;
    google_ai_overviews: EngineState; copilot: EngineState;
  };
  /**
   * Whether the site appeared at all on each engine (derived from the per-query
   * `client_appears` signal). Distinct from `by_engine` scores: an engine can
   * have appearances (appears = true) yet a low score, or vice versa.
   */
  appears_by_engine: EnginePresence;
  top_competitor: string | null;
  summary: string;
  /** Free audits only: what this result found that another tool can act on (tools/nextSteps.ts). */
  next_steps?: Array<{ tool: string; what: string }>;
  /** Present when the engine measured it; also folded into `summary`. */
  recommendation_gap?: RecommendationGap;
  /** Present when the engine recorded stances. */
  stance_counts?: StanceCounts;
  /** The questions put to the assistants for this score, when the report recorded them. */
  questions_asked?: string[];
  /** Pro only; null when unavailable — `trend_note` says why. */
  trend: AiVisibilityTrend | null;
  /** Present exactly when `trend` is null: the human-readable reason. */
  trend_note?: string;
  /** Present exactly when an engine was asked and did not answer. Also folded
   *  into `summary`, because a field the model never reads changes nothing. */
  coverage_note?: string;
  /**
   * Set ONLY when the business name could not be verified. The score is
   * computed from queries built around that name, so an unverified name means
   * the whole result may describe a different business. Also folded into
   * `summary`, because a field the model never reads changes nothing.
   */
  name_warning?: string;
  /** Present when the engine reported it: corroborated or externally verified. */
  name_verified?: boolean;
  /** Present when the engine reported it: "detected" | "user_supplied" | "domain_fallback". */
  name_source?: string;
  /**
   * The ranked cited-documents evidence behind the score, passed through from
   * the report. It reaches callers only via the subscription-gated audit tools
   * — there is no free live path; the keyless demo returns canned data. Same
   * tri-state as upstream: an array is the ranked list (at most ten rows,
   * enforced client-side as well); null means the recorded answers cited
   * nothing attributable; the key is ABSENT when the audit holds no readable
   * citation records — "never measured", not "cited nothing" — and a payload
   * whose rows are all malformed reads as absent, never as an empty list.
   */
  sources?: AiVisibilitySource[] | null;
  /**
   * Results asked from each place, beside (never instead of) the citywide score.
   * Absent when the report holds none (older reports, or the engine's local
   * places off): "never measured", not "no places". Each place is also one
   * sentence in `summary`.
   */
  places?: AiVisibilityPlace[];
  /** How many entries of the engine's block were left out (unreadable or inconsistent, or past the caps), at most 99. Absent when none. */
  places_not_shown?: number;
}

export interface AuditIssue {
  name: string;
  severity: Severity;
  module: string;
  url: string;
  details: string;
  recommendation: string;
}

export interface AuditSummary {
  /** Trial accounts only: what the weekly check found on their tracked sites. */
  weekly_changes?: WeeklyChanges;
  /** Pro only: the member's dashboard. */
  dashboard?: DashboardLink;
  /** Free audits only: one sentence of next_steps, as get_ai_visibility's summary carries it. */
  summary?: string;
  /** Free audits only: what this result found that another tool can act on (tools/nextSteps.ts). */
  next_steps?: Array<{ tool: string; what: string }>;
  scores: { ai_visibility: number | null; seo: number | null; security: number | null; performance: number | null };
  top_issues: AuditIssue[];
  report_url: string;
  /** Present when the engine measured it. */
  recommendation_gap?: RecommendationGap;
  /** Present when the engine recorded stances. */
  stance_counts?: StanceCounts;
  /**
   * Set ONLY when the business name could not be verified — the AI-visibility
   * score is built from queries around that name, so an unverified name puts
   * the whole score in question. run_audit carries it because it is the tool
   * most agents reach for first.
   */
  name_warning?: string;
}

export interface EngineChange {
  engine: string;
  from: number;
  to: number;
  delta: number;
}

export interface Changes {
  /** The overall move, or NULL when the two snapshots were answered by
   *  different engines: the engine computes the overall over the answers it
   * observed, so an overall averaged over a different set of engines is a
   *  different quantity and is not subtracted. `overall_note` names the
   *  engines. The digest's rule (website-auditor-api digest.js). */
  score_delta: number | null;
  engine_changes: EngineChange[];
  competitor_changes: unknown[];
  new_issues: unknown[];
  resolved_issues: unknown[];
  /** When the earlier of the two snapshots compared was captured. */
  from_captured_at?: string;
  /** When the later one was. */
  to_captured_at?: string;
  /**
   * The change in plain sentences an assistant can read back: the overall move, each assistant that moved, any newer
   * run the comparison leaves out, and what Pro checks each week. Built from the two snapshots and those newer runs,
   * so it never says more than they do. `note` also carries any snapshot passed over in between.
   */
  summary?: string;
  /** Snapshots passed over: they asked a different question, or do not record what they asked. */
  skipped_snapshots?: number;
  /**
   * Present exactly when `score_delta` is null: the two snapshots were answered by different engines, and which
   * answered each. Relay it — a null delta for this reason must not read like a null for want of history.
   */
  overall_note?: string;
  /**
   * get_changes only; get_monitoring_status puts its note on the site. Present when snapshots were passed over,
   * the two snapshots were answered by different engines, newer measured snapshots were left out of the series, or
   * newer weekly re-audits measured nothing: what, in words.
   */
  note?: string;
}

// ─── Scheduled monitoring (track_site / tracked domains) ───────────────────

export interface TrackedDomain {
  domain: string;
  cadence: string;
  active: boolean;
  digest_enabled: boolean;
  last_audited_at: string | null;
  next_run_at: string | null;
  created_at?: string | null;
}

/** Result of listing a user's tracked domains, with cap accounting. */
export interface TrackedDomainsList {
  limit: number;
  used: number;
  remaining: number;
  tracked: TrackedDomain[];
}

/** Result of enrolling (or re-confirming) a domain for weekly monitoring. */
export interface TrackResult {
  domain: string;
  cadence: string;
  active: boolean;
  /** True when this call created a new tracking; false when it already existed. */
  created: boolean;
  already_tracked: boolean;
}

export interface UntrackResult {
  domain: string;
  /** True if a tracking was removed; false if it wasn't tracked (idempotent). */
  removed: boolean;
  /** Slot accounting after removal, when the API reports it. */
  limit?: number;
  used?: number;
  remaining?: number;
}

/** One AI-visibility snapshot as returned by monitoring-status (read shape). */
export interface MonitoringSnapshot {
  score: number | null;
  by_engine: {
    chatgpt: number | null; perplexity: number | null; claude: number | null; gemini: number | null;
    /** The keyed engines: absent from an API that predates them, null on a free audit. */
    google_ai_overviews?: number | null; copilot?: number | null;
  };
  captured_at: string;
  is_simulated: boolean | null;
  source?: string | null;
  question?: SnapshotQuestion | null;
}

/**
 * Why monitoring-status returned the `previous` it did. `status` is the API's
 * value, read as a string like every upstream enum here: "baseline" (no earlier
 * measured snapshot), "compared", "rebaselined" (earlier measured snapshots
 * exist and none asked what `latest` asked) or "not_recorded" (`latest` does
 * not record it).
 */
export interface MonitoringComparison {
  status: string;
  /** "compared": the measured snapshots between the two, which asked something else or do not record what they asked. */
  skipped_snapshots?: number;
  /**
   * "rebaselined": what `latest` changed from: the newest earlier snapshot in the
   * series that recorded its question, failing that the newest earlier measured
   * snapshot that did, failing that the one just before.
   */
  prior?: { captured_at: string; question: SnapshotQuestion | null };
}

/** Per-domain monitoring status: tracking metadata + latest/previous snapshots. */
export interface MonitoringSite {
  domain: string;
  cadence: string;
  active: boolean;
  last_audited_at: string | null;
  next_run_at: string | null;
  snapshots_count: number;
  latest: MonitoringSnapshot | null;
  /** The most recent earlier snapshot that asked what `latest` asked, or null. */
  previous: MonitoringSnapshot | null;
  /** Absent from an API that predates it. */
  comparison?: MonitoringComparison | null;
}

/** The user's whole monitoring picture, with cap accounting. */
export interface MonitoringStatus {
  limit: number;
  used: number;
  remaining: number;
  sites: MonitoringSite[];
}

/** One site of GET /api/weekly-answers, unread; `week` is null when the API could not read it. */
export interface WeeklyAnswersSite {
  domain?: unknown;
  week?: ({ state?: unknown } & Record<string, unknown>) | null;
}

export interface WeeklyAnswers {
  sites: WeeklyAnswersSite[];
  /** Active sites the API did not read. */
  more: number;
}

export interface CompetitorRank {
  domain: string;
  score: number | null;
  note?: string;
}

/**
 * An engine/surface where a competitor APPEARS in AI answers and the primary
 * site does NOT — i.e. "where they appear that the site does not". This is an
 * appearance (presence/absence) gap, not a score comparison.
 */
export interface CompetitorGap {
  engine: string;
  competitor: string;
}

/** Rate-limit state, from the API's `X-RateLimit-*` response headers. */
export interface RateLimit {
  limit: number | null;
  remaining: number | null;
  reset: string | null;
}

/**
 * "time_limit": not started, because the audit could not have finished inside
 * one tool call's time limit (compare_competitors). Costs no quota.
 */
export type SkipReason = "quota" | "unreachable" | "time_limit" | "error";

export interface SkippedDomain {
  domain: string;
  reason: SkipReason;
  detail?: string;
}

/** Quota accounting for a `compare_competitors` call. */
export interface CompareQuota {
  /** Daily audit limit for the key, if known. */
  limit: number | null;
  /** Audits remaining after this call, if known (null = couldn't determine). */
  remaining: number | null;
  /** Fresh audits actually spent by this call. */
  audits_used: number;
  /** Competitors skipped specifically because the daily quota was exhausted. */
  audits_skipped: number;
  /** Domains served from a recent cached audit (cost no quota). */
  cached_reused: number;
  /** When the daily quota resets (ISO), if known. */
  reset: string | null;
}

/** What one audit offers a comparison: its counts, per-assistant detail and the questions it asked. */
export interface SiteReading {
  /** True when this audit's business name could not be verified: its figures rest on a possibly wrong business. */
  unverified?: boolean;
  counts?: StanceCounts;
  per_engine?: RecommendationGapEngine[];
  questions?: string[];
}

/** You against one competitor: each site's recommended answers as a share of its OWN answers. */
export interface CompetitorRecommendationGap {
  domain: string;
  /** Whether both audits asked the same set of questions; null when either did not record them. */
  same_questions: boolean | null;
  /** The assistants the figures are over (those that answered for both sites); null when that could not be checked. */
  assistants: string[] | null;
  state: "behind" | "level" | "ahead";
  /** Positive when the competitor is recommended more often. */
  gap_points: number;
  recommended: number;
  answers: number;
  /** Your recommended and total answers on the SAME basis this competitor's figures were computed on. */
  you_recommended: number;
  you_answers: number;
  /** True when this competitor's business name could not be verified: its figures rest on a possibly wrong business. */
  unverified: boolean;
}

export interface ComparisonRecommendationGap {
  state: "behind" | "level" | "ahead";
  gap_points: number;
  /** The competitor you trail most, on the assistants that answered for both sites. */
  rival: string;
  /** Other competitors with identical counts over the identical basis: one gap, all named. */
  tied_with: string[];
  /** Whether both audits asked the same set of questions; null when either did not record them. */
  same_questions: boolean | null;
  /** The assistants the figures are over (those that answered for both sites); null when that could not be checked. */
  assistants: string[] | null;
  rival_recommended: number;
  rival_answers: number;
  you_recommended: number;
  you_answers: number;
  /** Competitors left out because their audit recorded no stances. */
  not_compared: string[];
  sentence: string;
  /** Every competitor with stance counts, the one you trail most first (each on its own like-for-like basis). */
  by_competitor: CompetitorRecommendationGap[];
}

export interface Comparison {
  /** Pro only: the member's dashboard. */
  dashboard?: DashboardLink;
  ranking: CompetitorRank[];
  gaps: CompetitorGap[];
  /** Quota accounting so an agent knows what was spent and what remains. */
  quota: CompareQuota;
  /** Domains that were not ranked, each with an explicit reason. */
  skipped: SkippedDomain[];
  /** Human/agent-readable summary of what was compared vs. skipped and why. */
  summary: string;
  /**
   * How far behind the competitor you trail most you are, compared like for like.
   * Present only when your audit and at least one competitor's recorded stances.
   */
  recommendation_gap?: ComparisonRecommendationGap;
  /**
   * The market every audit in this comparison was scored in, or null when
   * none was given and each domain's own location was detected.
   *
   * Present so a reader can tell a scoped comparison from an unscoped one.
   * They are different measurements — different questions, different
   * competitors — and diffing them as if they were the same is how a score
   * appears to move when nothing changed.
   */
  market: string | null;
}

// ─── Phase-1 read tools (benchmark / recommendations / schema / report) ────
// Tool return shapes from the listing-and-tools doc, wired to the new
// website-auditor-api endpoints (PR #10). The client strips each endpoint's
// `success` envelope and returns exactly these shapes.

/** `get_benchmark` — percentile/peer context for a domain's AI visibility. */
export interface Benchmark {
  /** The domain's percentile within its industry/geo peer set (0–100). */
  percentile: number;
  /** Median AI-visibility score across the peer set. */
  peer_median: number;
  /** How many peers the percentile/median are computed over. */
  sample_size: number;
  /** Human-readable position summary (e.g. "top 15% for legal services in TX"). */
  position_summary: string;
}

/** One next step from `get_recommendations`, built from the audit's evidence. */
export interface Recommendation {
  /** The step's id ("crawlers", "listing-yelp", …): the same id the 90-day
   *  plan (get_gtm_plan) schedules it by. */
  id?: string;
  /** Its place in the list, 1 first: the "Recommendation N" the plan shows
   *  (for the API's score-based fallback, source "generic" with ids
   *  engine-*, its place in that list alone — the plan never schedules it). */
  rank?: number;
  action: string;
  why: string;
  expected_impact: string;
  effort: string;
  /** Where the step came from: "ai_crawler_block", "authority_task", … or
   *  "generic" for the API's score-based fallback. */
  source?: string;
  /** The figures the step rests on; its keys depend on `source`. */
  evidence?: Record<string, unknown>;
  /** True on the free list's one step that only counts what Pro shows. */
  locked?: boolean;
  /** Pro: the file in `GET /api/fixes` that fixes this finding. */
  fix_id?: string;
}

/** `get_recommendations` — ranked next steps from the domain's latest audit. */
export interface Recommendations {
  /** Trial accounts only: what the weekly check found on their tracked sites. */
  weekly_changes?: WeeklyChanges;
  /** Pro only: the member's dashboard. */
  dashboard?: DashboardLink;
  /** The audit the steps come from. */
  run_id?: string | null;
  /** Which list the API served: the whole one ("pro") or the free one. */
  tier?: "free" | "pro";
  recommendations: Recommendation[];
}

/**
 * `generate_schema` — a JSON-LD draft with name placeholders, plus what to
 * replace before placing it.
 */
export interface SchemaResult {
  /**
   * The JSON-LD document (object or array). A DRAFT, not finished markup:
   * every name field arrives as a placeholder — "Your Business Name" on the
   * business types, and on a Product the product's own name and brand as
   * "Your Product Name" and "Brand Name" — that the owner must replace with
   * real names confirmed with them, never guessed from the domain or copied
   * from an audit.
   */
  jsonld: unknown;
  /**
   * What to replace in the draft first — each name placeholder, confirmed with
   * the owner — then where/how to place the finished snippet (e.g. "in the
   * <head> of every page"). The replacement ask comes before the placement;
   * relay both.
   */
  placement_notes: string;
}

/** `get_report` — shareable report URL + embeddable badge snippet. */
export interface ReportLinks {
  report_url: string;
  badge_html: string;
  /** Trial accounts only: what the weekly check found on their tracked sites. */
  weekly_changes?: WeeklyChanges;
}

// ── Growth plan (POST /api/growth-plan) ────────────────────────────────

/** One chat message on the proxy's transcript wire. */
export interface GtmChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GtmPlanSection {
  title: string;
  body_lines: string[];
}

/**
 * One action card inside a phase.
 *
 * Every key is always PRESENT on the wire and `null` when the plan did not
 * write it — the engine builds the card with `dict.fromkeys(_ACTION_FIELDS)`
 * (chaos_tester gtm_chat.py, parse_plan_actions) precisely so nothing is
 * inferred: a missing effort is null and the chip is not drawn, and a
 * priority outside the two values the design has styles for is dropped
 * rather than passed through. Nullable, therefore, rather than optional —
 * and never defaulted here, which would put a commitment on the customer's
 * calendar that no model produced.
 */
export interface GtmPlanAction {
  title: string;
  effort: string | null;
  priority: string | null;
  why: string | null;
  goal: string | null;
  steps: string[];
}

/** One 30-day band of the plan. The three bands are fixed engine-side. */
export interface GtmPlanPhase {
  phase: number;
  range: string;
  name: string;
  short: string;
  headline: string | null;
  focus: string | null;
  actions: GtmPlanAction[];
}

/**
 * What POST /api/growth-plan answers, envelope stripped.
 *
 * `plan_phases` is OPTIONAL and that is the contract, not laziness. The
 * engine answers `[]` for a plan that did not follow the card contract
 * rather than refusing a deliverable it already billed for, and the proxy
 * forwards the key by PRESENCE (`k in engineBody`). So the two empty
 * answers mean different things and must stay distinguishable here:
 * `[]` — this engine parsed no cards, render the prose; absent — an engine
 * older than the one that added them.
 */
export interface GtmPlanResponse {
  plan_markdown: string;
  plan_sections: GtmPlanSection[];
  sources_used: string[];
  model: string;
  plan_phases?: GtmPlanPhase[];
}

/** What the get_gtm_plan tool returns to the host model. */
export interface GtmPlanResult {
  domain: string;
  /** Pro only: the member's dashboard. */
  dashboard?: DashboardLink;
  /** `phases` is absent, never `[]`, when the wire did not carry the key. */
  plan: { markdown: string; sections: GtmPlanSection[]; phases?: GtmPlanPhase[] };
  sources_used: string[];
  model: string;
  /** Additive, never an error: set when the plan had no citation evidence. */
  evidence_note?: string;
  summary: string;
}

// ── "Get this fix" (website-auditor-api routes/fix.js: served fixes) ─────────
//
// Relayed as the API sends them: the API already picks the fields each route
// documents, and the engine (chaos_tester served_fixes.py) owns their shape.
// Only the fields the MCP reads are typed; real rows carry more.

/** A fix request as the owner sees it (served_fixes.public_request). */
export interface FixRequest {
  id?: string | null;
  kind?: string | null;
  /** How it was asked for: "served" (the dashboard), "mcp" or "api". */
  path?: string | null;
  platform?: string | null;
  /** "live", "missing", or null before any check reached the site. */
  status?: string | null;
  presses?: number | null;
  requested_at?: string | null;
  last_pressed_at?: string | null;
  applied_at?: string | null;
  checked_at?: string | null;
  verified_at?: string | null;
  check?: FixCheck | null;
  [key: string]: unknown;
}

/** One of the site's fixes in the overview. */
export interface FixSummary {
  kind?: string;
  title?: string;
  needed?: boolean;
  why?: string;
  can_apply?: boolean;
  request?: FixRequest | null;
  [key: string]: unknown;
}

/** GET /api/fix — the site's fixes, top first. */
export interface FixOverview {
  site?: { domain?: string; [key: string]: unknown };
  /** The site's detected platform ("unknown" when none was). */
  platform?: string;
  /** The platforms an owner may pick: [{key, label}]. */
  platforms?: Array<{ key?: string; label?: string; [key: string]: unknown }>;
  /** The kind of the top fix, or null when none is needed that the platform can take. */
  top?: string | null;
  fixes: FixSummary[];
}

/**
 * The confirm block (chaos_tester ai_description.confirm_view): each fact with
 * what the site says and what the owner confirmed, `confirmed_at`, the facts
 * gone stale, and whether the facts can be confirmed now.
 */
export interface ConfirmBlock {
  kind?: string | null;
  facts?: Array<{ fact?: string; label?: string; site?: unknown; confirmed?: string | null; [key: string]: unknown }>;
  confirmed_at?: string | null;
  stale?: string[];
  can_confirm?: boolean;
  [key: string]: unknown;
}

/**
 * Exactly what a confirm block shows ({kind, facts: {fact: the site's value}}).
 * A confirmation sends it back unchanged: it is the engine's proof that the
 * owner was shown these facts, so it is never rebuilt or edited here.
 */
export interface FactsSeen {
  kind?: string | null;
  facts: Record<string, unknown>;
  [key: string]: unknown;
}

/** GET /api/fix/facts. `seen` is absent when the block's facts can't be confirmed yet. */
export interface FixFacts {
  confirm: ConfirmBlock;
  seen?: FactsSeen;
  /** The business name the audits found, to fill the name fact where the site states none. */
  name: string;
}

/** POST /api/fix/confirm. `seen` is null when the facts can't be confirmed again now. */
export interface ConfirmFactsResult {
  confirm: ConfirmBlock;
  seen: FactsSeen | null;
}

export interface FixBlock {
  id?: string;
  label?: string;
  format?: string;
  content?: string;
  filename?: string;
  [key: string]: unknown;
}

/** The steps for one platform (chaos_tester fix_steps.steps). */
export interface FixSteps {
  platform?: string;
  label?: string;
  steps?: string[];
  note?: string | null;
  agent_prompt?: string | null;
  picker?: Array<{ key?: string; label?: string }> | null;
  can_apply?: boolean;
  [key: string]: unknown;
}

/** A fix, finished: each block ready to copy, and the steps for the site's platform. */
export interface ServedFix {
  kind?: string;
  title?: string;
  facts?: Record<string, string>;
  blocks?: FixBlock[];
  advice?: string | null;
  checks?: string[];
  steps?: FixSteps;
  copy_all?: string | null;
  [key: string]: unknown;
}

/** POST /api/fix — "Get this fix". */
export interface FixPress {
  request: FixRequest;
  fix: ServedFix;
}

/** What "I've added it" found on the live site. */
export interface FixCheck {
  live?: boolean;
  /** False when the site did not answer: that says nothing about the fix. */
  reached?: boolean;
  missing?: Array<{ fact?: string; what?: string; detail?: string }>;
  checked_at?: string;
  [key: string]: unknown;
}

/** POST /api/fix/check — "I've added it". */
export interface FixCheckResult {
  request: FixRequest;
  check: FixCheck;
}

