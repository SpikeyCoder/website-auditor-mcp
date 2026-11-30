/**
 * A PRO_REQUIRED that says what was blocked.
 *
 * Between 2026-11-05 and 2026-11-30, 63 ChatGPT users were told a tool was not in
 * their plan and none opened checkout within seven days. The reply said audits need a
 * subscription, listed six features when the user had asked for one, and pointed to
 * get_sample_audit, which 16 of them then ran as a dead end. This words the reply for the
 * tool that was blocked, with the member's own facts, and carries them as `offer`:
 *
 *   { feature, site, competitor, trial_eligible, trial_charge_date,
 *     free_audits_left, free_audits_reset, upgrade_url, summary }
 *
 * WHAT IS MADE AN OFFER ABOUT. Two PRO_REQUIRED answers, and only these: the one gateProTool
 * makes for a verified plan without the tool (details.reason PLAN_REQUIRED_REASON), and a
 * free account's monthly cap. A PRO_REQUIRED the API itself sent (an Agency feature, a client
 * site) or a free account's daily or per-minute limit keeps its own words: the first is not
 * "part of Pro", and the second clears with time.
 *
 * WHAT A SURFACE MAY SAY. A server that is not directory-listed says the trial and the price
 * (the copy the product asked for). A directory-listed one says what is true and nothing that sells
 * (mayPromote says which surface, and for which reply):
 * OpenAI's plugin guidelines 5.1 forbid a plugin to "display subscription plans, initiate new
 * subscriptions, or promote upgrades", and allow it to "explain that a certain feature is not
 * available with the user's current plan" and to "link to an informational page describing
 * available plans" (developers.openai.com/plugins/plugin-guidelines). Anthropic's directory
 * policy has no rule on upsells in a tool result, and the connector's copy has been neutral by
 * the owner's decision; mayPromote is the one place to change that. So a directory surface gets
 * the same specificity (the feature, the site, the free audits left and when they come back) and
 * none of the trial, the price, the charge date or the call to action, which are not even handed
 * over in `offer` (null), so there is nothing for the model to promote with.
 *
 * THE FACTS are website-auditor-api's (POST /api/mcp/upgrade-offer), asked once, bounded by
 * OFFER_TIMEOUT_MS, and every one checked here again before it is said. When they cannot be had
 * the reply is still specific to the tool ("your site"), promises no trial (its terms are
 * unknown), and keeps the sample pointer (an audit on record is unknown).
 */
import type { WaConfig } from "../config.js";
import { isDirectoryChannel } from "../config.js";
import { FREE_AUDIT_LIMIT_REASON, allowanceNote as allowanceNoteOf, validMonthlyReset } from "../api/errors.js";
import { PLAN_REQUIRED_REASON, FREE_MONTHLY_AUDITS, PRO_DAILY_AUDITS, type ToolDeps, type ToolResult } from "./context.js";
import { plainName, HOST_RE } from "./nextStep.js";
import { PRICE, siteHostname, tracedLink } from "./upgrade.js";

/** How long a PRO_REQUIRED reply waits for the facts: it is the failure path, and must not be slow. */
export const OFFER_TIMEOUT_MS = 1500;

export type OfferFeature =
  | "tracking" | "comparison" | "ai_visibility" | "gtm_plan" | "audits"
  | "benchmark" | "structured_data" | "fixes" | "pro_tool";

const FEATURE_OF: Readonly<Record<string, OfferFeature>> = {
  track_site: "tracking",
  untrack_site: "tracking",
  list_tracked_sites: "tracking",
  get_monitoring_status: "tracking",
  get_changes: "tracking",
  compare_competitors: "comparison",
  get_ai_visibility: "ai_visibility",
  get_gtm_plan: "gtm_plan",
  run_audit: "audits",
  get_benchmark: "benchmark",
  generate_schema: "structured_data",
  list_fixes: "fixes",
  get_fix: "fixes",
  check_fix: "fixes",
  get_fix_facts: "fixes",
  confirm_facts: "fixes",
};

/** The facts, as this server will say them: each already checked. */
export interface OfferFacts {
  site: string | null;
  competitor: string | null;
  trial_eligible: boolean | null;
  trial_charge_date: string | null;
  free_audits_left: number | null;
  free_audits_reset: string | null;
}

export interface UpgradeOffer extends OfferFacts {
  feature: OfferFeature;
  upgrade_url: string;
  summary: string;
}

const NO_FACTS: OfferFacts = {
  site: null, competitor: null, trial_eligible: null, trial_charge_date: null, free_audits_left: null, free_audits_reset: null,
};

// A day, or an instant (the cap's own `resets_at`): its UTC day is the date.
const DATE_RE = /^(\d{4}-\d{2}-\d{2})(?:T[\d:.]+Z)?$/;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The calendar day ("2026-12-07") of a day or an instant, or null for anything that is not a real one. */
function dayOf(date: unknown): string | null {
  const day = typeof date === "string" ? DATE_RE.exec(date)?.[1] : undefined;
  if (!day) return null;
  const [y, m, d] = [Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))];
  const real = new Date(Date.UTC(y, m - 1, d));
  // A round trip: Date alone rolls 2026-02-31 over to March 3.
  return real.getUTCFullYear() === y && real.getUTCMonth() === m - 1 && real.getUTCDate() === d ? day : null;
}

/** "2026-12-07" as "December 7, 2026" (a calendar date: no clock to get wrong), or null for anything that is not one. */
export function sayDate(date: unknown): string | null {
  const day = dayOf(date);
  return day ? `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}` : null;
}

/** What the API said, each field checked: one that does not hold is null, never repaired. */
function readFacts(raw: unknown): OfferFacts {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return NO_FACTS;
  const o = (raw as { offer?: unknown }).offer;
  if (!o || typeof o !== "object" || Array.isArray(o)) return NO_FACTS;
  const f = o as Record<string, unknown>;
  const left = f.free_audits_left;
  const reset = typeof f.free_audits_reset === "string" && sayDate(f.free_audits_reset) ? f.free_audits_reset : null;
  const charge = typeof f.trial_charge_date === "string" && sayDate(f.trial_charge_date) ? f.trial_charge_date : null;
  return {
    site: typeof f.site === "string" && HOST_RE.test(f.site) && f.site.length <= 253 ? f.site.toLowerCase() : null,
    competitor: plainName(f.competitor),
    trial_eligible: typeof f.trial_eligible === "boolean" ? f.trial_eligible : null,
    trial_charge_date: charge,
    free_audits_left: typeof left === "number" && Number.isInteger(left) && left >= 0 && left <= FREE_MONTHLY_AUDITS ? left : null,
    free_audits_reset: reset,
  };
}

/** The facts, or none: asked once, bounded, and a failure of any kind is "none". Never throws. */
export async function fetchOfferFacts(deps: ToolDeps, tool: string): Promise<OfferFacts> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      deps.client.getUpgradeOffer({ tool, timeoutMs: OFFER_TIMEOUT_MS }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), OFFER_TIMEOUT_MS); }),
    ]);
    return answer === null ? NO_FACTS : readFacts(answer);
  } catch {
    return NO_FACTS;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Whether the reply may state the trial and the price, and ask for the signup.
 *
 * A plan boundary follows `upsellStyle`, which governs what the paywall ANSWERS say (config.ts ToolCopy): under
 * "info" (the hosted ChatGPT server) never, under "link" they state the price and the trial: the Claude
 * connector's descriptions are neutral, its answers are not (tests/http/claudeConnector.test.ts pins that). A free
 * account's monthly cap is the other case: a directory-listed host of either kind says only what is used and when
 * it comes back (isDirectoryChannel; the cap's own wording, tests/tools/freeMonthlyCap.test.ts).
 */
function mayPromote(config: Pick<WaConfig, "upsellStyle" | "toolCopy">, cap: boolean): boolean {
  return cap ? !isDirectoryChannel(config) : config.upsellStyle !== "info";
}

/** "$49/month" as "$49 a month". */
export function priceSentence(): string {
  const m = /^\$(\d+)\/month$/.exec(PRICE);
  return m ? `$${m[1]} a month` : PRICE;
}

/** The first words, and what the assistant will do once the plan is there, for a tool. */
function wording(feature: OfferFeature, site: string, competitor: string | null): { lead: string; action: string } {
  switch (feature) {
    case "tracking":
      return {
        lead: `Tracking ${site} each week`,
        action: competitor ? `set up tracking against ${competitor} right away` : "set up tracking right away",
      };
    case "comparison":
      return { lead: `Comparing ${site} with ${competitor ?? "a competitor"}`, action: "run the comparison right away" };
    case "ai_visibility":
      return { lead: `The full AI visibility check for ${site}`, action: "run it right away" };
    case "gtm_plan":
      return { lead: `A step-by-step plan for ${site}`, action: "build it right away" };
    case "audits":
      return { lead: `A full audit of ${site}`, action: "run it right away" };
    case "benchmark":
      return { lead: `Benchmarking ${site} against similar businesses`, action: "run it right away" };
    case "structured_data":
      return { lead: `Structured data for ${site}`, action: "write it right away" };
    case "fixes":
      return { lead: `Step-by-step fixes for ${site}`, action: "walk you through them right away" };
    default:
      return { lead: "This tool", action: "carry on right away" };
  }
}

function freeAuditsSentence(left: number | null, tool: string): string {
  if (tool === "run_audit" || left === null || left < 1) return "";
  return ` You still have ${left} free ${left === 1 ? "audit" : "audits"} this month.`;
}

function resetSentence(date: string | null, promote: boolean): string {
  const said = date ? sayDate(date) : null;
  if (promote) return said ? `They reset on ${said} (UTC).` : "They reset at the start of next month (UTC).";
  return said ? `they reset on ${said} (UTC).` : "they reset at the start of next month (UTC).";
}

function planSummary(opts: {
  feature: OfferFeature; tool: string; facts: OfferFacts; promote: boolean; eligible: boolean;
}): string {
  const { feature, tool, facts, promote, eligible } = opts;
  const site = facts.site ?? "your site";
  const { lead, action } = wording(feature, site, facts.competitor);
  const allowance = freeAuditsSentence(facts.free_audits_left, tool);
  if (!promote) return `${lead} is not included in this account's current Website Auditor plan.${allowance}`;
  const terms = eligible
    ? `Start a 7-day free trial here (card needed, no charge until ${sayDate(facts.trial_charge_date)}) and I'll ${action}.`
    : `Pro is ${priceSentence()}, billed from today. Subscribe here and I'll ${action}.`;
  return `${lead} is part of Pro. ${terms}${allowance}`;
}

function capSummary(opts: { facts: OfferFacts; promote: boolean; eligible: boolean }): string {
  const { facts, promote, eligible } = opts;
  const reset = resetSentence(facts.free_audits_reset, promote);
  if (!promote) return `The ${FREE_MONTHLY_AUDITS} free audits included this month are used; ${reset}`;
  const site = facts.site ?? "your site";
  const terms = eligible
    ? `Start a 7-day free trial here (card needed, no charge until ${sayDate(facts.trial_charge_date)}).`
    : `Pro is ${priceSentence()}, billed from today.`;
  return `You've used your ${FREE_MONTHLY_AUDITS} free audits this month. ${reset} ` +
    `Pro includes up to ${PRO_DAILY_AUDITS} audits a day and weekly tracking of ${site}. ${terms}`;
}

/**
 * `result` with the offer on it, when it is a PRO_REQUIRED this words (see the header); otherwise `result`
 * itself. `tool` is the tool that was called, `args` its arguments (only a site's hostname is read from
 * them, for the link). Never throws.
 */
export async function withUpgradeOffer(
  result: ToolResult<unknown>,
  ctx: { tool: string; args: Record<string, unknown>; deps: ToolDeps },
): Promise<ToolResult<unknown>> {
  if (result.ok || result.error.code !== "PRO_REQUIRED") return result;
  const e = result.error;
  const details = e.details as { reason?: unknown; limit?: unknown; resets_at?: unknown } | undefined;
  const cap = details?.reason === FREE_AUDIT_LIMIT_REASON && details.limit === "monthly_cap";
  if (!cap && details?.reason !== PLAN_REQUIRED_REASON) return result;

  const { tool, args, deps } = ctx;
  const config = deps.config;
  const facts = await fetchOfferFacts(deps, tool);
  const promote = mayPromote(config, cap);
  // The trial is promised only when the API said the member is eligible AND gave the day the first charge would be.
  const eligible = promote && facts.trial_eligible === true && facts.trial_charge_date !== null;
  const feature: OfferFeature = cap ? "audits" : FEATURE_OF[tool] ?? "pro_tool";
  // The link is for the site the user asked about, else the site of their audit: the hostname only.
  const asked = typeof args.domain === "string" ? siteHostname(args.domain) : undefined;
  // The words are about the site the user asked about when it is not the audit's: the audit's rival is
  // that site's, not this one's, so no competitor is named for it. `offer` itself stays the audit's facts.
  // (Compared as siteHostname reads both, as the API's own spelling of a host may differ from this one's.)
  const auditSite = siteHostname(facts.site ?? undefined);
  const spoken: OfferFacts = asked && auditSite && asked !== auditSite ? { ...facts, site: asked, competitor: null } : facts;
  // The refusal is the authority on its own cap: the engine said the audits are used, and on which day they
  // come back, so the API's separate count and day (read from the audit log) yield to it.
  const resetsAt = cap ? validMonthlyReset(details?.resets_at) ?? null : null;
  const resetDay = dayOf(resetsAt);
  const summary = cap
    ? capSummary({ facts: { ...spoken, free_audits_reset: resetDay ?? spoken.free_audits_reset }, promote, eligible })
    : planSummary({ feature, tool, facts: spoken, promote, eligible });

  const upgradeUrl = tracedLink(config, { cause: "mcp-limit", tool, site: asked ?? facts.site ?? undefined, plan: promote });

  const note = cap ? allowanceNoteOf(e.message) : undefined;
  const sample = facts.site === null
    ? " In the meantime get_sample_audit works without a plan and shows the exact output format."
    : "";
  const link = promote ? `${summary} ${upgradeUrl} .` : `${summary} Plans are described at ${upgradeUrl} .`;
  const message = `${link}${note ? ` ${note}` : ""}${sample}`;

  const offer: UpgradeOffer = {
    feature,
    site: facts.site,
    competitor: facts.competitor,
    // A directory-listed surface is handed nothing to promote with.
    trial_eligible: promote ? facts.trial_eligible : null,
    trial_charge_date: promote ? facts.trial_charge_date : null,
    // On a cap, none are left and the day is the refusal's.
    free_audits_left: cap ? 0 : facts.free_audits_left,
    free_audits_reset: cap ? resetDay ?? facts.free_audits_reset : facts.free_audits_reset,
    upgrade_url: upgradeUrl,
    summary,
  };
  return { ok: false, error: { ...e, message, upgrade_url: upgradeUrl, offer } };
}
