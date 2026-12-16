/**
 * check_upgrade_status [Free]
 *
 * Reports the caller's own subscription standing: tier, raw status, period
 * end, and what upgrading unlocks. Works with any valid key (the upstream
 * /api/subscription endpoint is deliberately not Pro-gated) and never spends
 * audit quota — it isn't an audit, so it bypasses the free-tier meter.
 *
 * The 7-day free trial was restored for new subscriptions on 2026-08-04
 * (removed 2026-07-27), so the upsell messages name it — always WITH its
 * prerequisites (price, payment method, Terms) in the same sentence, per the
 * disclosure rule the web surfaces follow: the trial is when billing starts
 * on the paid plan, never a second free tier. The eligibility caveat matters
 * too: a customer who used a trial in the last 12 months is billed
 * immediately, so the copy says "may", and checkout tells the truth.
 */
import type { WeeklyChanges } from "../api/types.js";
import type { PaidPlan } from "../api/plans.js";
import { API_KEY_PREFIX, MALFORMED_KEY_MESSAGE } from "../auth/entitlements.js";
import { WaApiError } from "../api/errors.js";
import { ALREADY_CONNECTED_NOTE, fromApiError, freeAllowance, freeAllowanceApplies, isFreeAuditCaller, keySetupNote, ok, UNVERIFIED_MESSAGE, type ToolDeps, type ToolResult } from "./context.js";
import { oauthEnabled } from "../auth/oauth.js";
import { startWeeklyChanges, NO_WEEKLY } from "./weeklyChanges.js";
import { PRICE, trialTerms, tracedLink, plansAreDescribedAt } from "./upgrade.js";
import { fetchOfferFacts, sayDate, type OfferFacts } from "./upgradeOffer.js";
import { FREE_MONTHLY_AUDITS } from "./context.js";

/** How a paid plan reads in a sentence. */
const PLAN_LABEL: Record<PaidPlan, string> = { pro: "Pro", agency: "Agency", enterprise: "Enterprise" };

export interface UpgradeStatus {
  tier: "none" | "free" | "pro";
  /**
   * The paid plan behind `tier: "pro"`: an Agency or Enterprise account reads
   * "pro" in `tier` (the API's own public answer, so no gate locks it out) and
   * says which plan it is here. Absent without a live subscription.
   */
  plan?: PaidPlan;
  /** Raw subscription status ('active', 'trialing', 'canceled', 'none', …). */
  status: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  /** Where to sign in / subscribe / manage the subscription. */
  upgrade_url: string;
  /** Human-readable summary of the standing and the next step, if any. */
  message: string;
  /** Trial accounts only: what the weekly check found on their tracked sites. */
  weekly_changes?: WeeklyChanges;
}

/** The free allowance as a fact: how much of this UTC month's is left and when it comes back; "" when the API did not say. */
function allowanceSentence(facts: OfferFacts): string {
  if (facts.free_audits_left === null) return "";
  const reset = facts.free_audits_reset ? sayDate(facts.free_audits_reset) : null;
  const when = reset ? `on ${reset} (UTC)` : "at the start of next month (UTC)";
  return facts.free_audits_left > 0
    ? `You have ${facts.free_audits_left} of ${FREE_MONTHLY_AUDITS} free audits left this month; they reset ${when}.`
    : `The ${FREE_MONTHLY_AUDITS} free audits included this month are used; they reset ${when}.`;
}

/** The API said this account may start a trial, and the day the first charge would be. */
function trialKnown(facts: OfferFacts): boolean {
  return facts.trial_eligible === true && sayDate(facts.trial_charge_date) !== null;
}

function startTrial(facts: OfferFacts, link: string): string {
  return `Start a 7-day free trial at ${link} (no charge until ${sayDate(facts.trial_charge_date)}, then ${PRICE}; ` +
    `starting requires adding a payment method and accepting the Terms).`;
}

export async function checkUpgradeStatus(_args: Record<string, never>, deps: ToolDeps): Promise<ToolResult<UpgradeStatus>> {
  // A traced link, not the raw config value: this is the tool people run BECAUSE
  // they have no working key, so its link is among the likeliest to be followed
  // — and was the one guaranteed not to attribute the signup it produced. It says it came from
  // here (?source=mcp-status), so a click is told from one a tool's limit caused. The reply
  // that makes an offer asks for the Pro paywall (&plan=pro) as well: offerLink.
  const link = (plan: boolean) => tracedLink(deps.config, { cause: "mcp-status", tool: "check_upgrade_status", plan });
  const upgradeUrl = link(false);

  if (!deps.config.apiKey) {
    return ok({
      tier: "none",
      status: "none",
      current_period_end: null,
      cancel_at_period_end: false,
      upgrade_url: upgradeUrl,
      // Not "a free account and API key": the account is free, the key is not
      // — POST /api/keys is behind requireProSession. Read as one phrase it
      // promises a working key for nothing, which strands the reader one step
      // earlier than the missing restart does. This branch also covers people
      // who ARE subscribed and simply haven't set a key, so it states the
      // requirement rather than pitching the trial (the never-subscribed
      // branch below does that, with the full disclosure).
      // This is the tool an UNLINKED ChatGPT user actually reaches — it is one
      // of the two declared `noauth`, so it answers before any login exists.
      // Telling that reader to mint a key and put it in a header describes a
      // procedure their client does not have, and contradicts the "there is no
      // key to paste" copy the same model reads from every other tool. It
      // cannot carry a challenge (this is a success, and `_meta` is lifted only
      // from errors), so the wording is the whole remedy.
      // A token that did not resolve (http.ts, authVia "unresolved_token") is
      // not "no account yet": it is the same unverified connection every gated
      // tool reports, so it gets the same retry-or-reconnect answer and no price.
      message:
        deps.transport === "http" && oauthEnabled(deps.config) && deps.authVia === "unresolved_token"
          ? UNVERIFIED_MESSAGE
          : deps.transport === "http" && oauthEnabled(deps.config)
          ? `This request arrived without a Website Auditor connection. ` +
            // This success carries no challenge, so no prompt follows it; and
            // how a host connects differs (ChatGPT offers it mid-chat, Codex
            // and Cursor sign in ahead), so the copy names neither.
            `Connect a Website Auditor account in your app — there is no key to paste. ` +
            (freeAllowanceApplies(deps)
              // Where the account will have free audits, what they are and not that audits need a plan. No price or trial
              // here: this reply states none to someone who has not connected, on any surface (the first-connection
              // AUTH_REQUIRED and the sample's note are where a link-style answer states Pro's terms).
              ? `${freeAllowance(deps.config.upsellStyle, { channel: deps.config.freeAuditsChannel })}. ${plansAreDescribedAt(deps.config, undefined, upgradeUrl)} .`
              : `Audits also need ` +
                (deps.config.upsellStyle === "info"
                  // The space before each stop keeps the URL a token of its own.
                  ? `a Website Auditor plan on the connected account. ${plansAreDescribedAt(deps.config, undefined, upgradeUrl)} .`
                  : `an active subscription on the connected account: ${upgradeUrl} .`)) +
            ` ${ALREADY_CONNECTED_NOTE}`
          : deps.config.upsellStyle === "info"
          ? `No API key is configured. A key comes from a Website Auditor plan. ` +
            `${plansAreDescribedAt(deps.config, undefined, upgradeUrl)}. ${keySetupNote(deps.transport)}`
          // No price in either: these readers include members who have not
          // set a key, who may be on an earlier price than a new signup pays.
          : `No API key is configured. Create one at ${upgradeUrl} — minting a key requires an ` +
            `active subscription. ${keySetupNote(deps.transport)}`,
    });
  }

  // A key that cannot be one of ours is settled here, exactly as
  // DefaultSubscriptionProvider.resolve settles it — the API rejects a missing
  // `wa_` prefix before it hashes or looks anything up, so the round trip can
  // only come back 401.
  //
  // This tool does not go through resolve() (it reports standing rather than
  // gating on it, and is the one tool a caller with a broken key is MEANT to
  // reach), so the prefix short-circuit added there in 1.0.15 never covered
  // this path. It was the last one still making the call: production
  // api_request_logs show /api/subscription as the ONLY route in the whole API
  // that records a malformed_key 401, because every other Pro tool is gated
  // client-side and never reaches the network with a bad key.
  //
  // The reader sees no difference from the 401 it replaces. The API answers a
  // bad prefix with this exact sentence, and fromApiError attaches the same
  // signup link — MALFORMED_KEY is a key rejection, so `attachUpgrade` holds.
  //
  // It carries keySetupNote because the bare sentence dead-ends. Every OTHER
  // key failure in the package ends by saying where the key goes: gateProTool's
  // invalid branch appends it, and so does the no-key branch above. This one
  // did not, which left the tool whose own header calls it "the one tool a
  // caller with a broken key is MEANT to reach" as the only surface that names
  // the problem and not the remedy — and a typo'd key is exactly what still
  // lands here now that a placeholder is normalized away upstream.
  if (!deps.config.apiKey.startsWith(API_KEY_PREFIX)) {
    return fromApiError(
      new WaApiError("MALFORMED_KEY", `${MALFORMED_KEY_MESSAGE} ${keySetupNote(deps.transport)}`),
      deps.config,
      deps.transport,
      deps.authVia,
    );
  }

  let sub;
  try {
    sub = await deps.client.getSubscription();
  } catch (e) {
    return fromApiError(e, deps.config, deps.transport, deps.authVia);
  }

  // Started once getSubscription has said whether this is a trial (so no second
  // subscription read), and awaited at the return.
  const weeklyRead = sub.tier === "pro" ? startWeeklyChanges(deps, { trialing: sub.status === "trialing" }) : NO_WEEKLY;

  const periodEnd = sub.current_period_end ?? null;
  const canceling = sub.cancel_at_period_end === true;

  // Under info style even a member's own "resubscribe" link is a new
  // subscription the plugin would be promoting, so it says where plans are
  // described instead (plansAreDescribedAt).
  // The plan's own name: an Agency member is not told they have Pro.
  const label = PLAN_LABEL[sub.plan ?? "pro"];
  const keepPlan = deps.config.upsellStyle === "info"
    ? `${plansAreDescribedAt(deps.config, undefined, upgradeUrl)}.`
    : `Resubscribe at ${upgradeUrl} to keep ${label} tools.`;

  // The link the reply carries: the plain status link, or the one that asks for the Pro paywall where it makes an offer.
  let offerLink = upgradeUrl;
  let message: string;
  if (sub.tier === "pro" && sub.status === "trialing") {
    // A canceled-mid-trial subscription stays `trialing` with
    // cancel_at_period_end=true — it will NOT convert or charge, so the
    // auto-conversion wording would be flatly wrong for that state.
    message = canceling
      ? `Free trial active${periodEnd ? ` until ${periodEnd}` : ""}, but set not to convert — ${label} access simply ends then. ` +
        keepPlan
      : `Free trial active${periodEnd ? ` until ${periodEnd}` : ""} — all ${label} tools are unlocked. ` +
        (deps.config.upsellStyle === "info"
          // The info link is a plans page, where nothing can be cancelled.
          ? `The subscription starts automatically when the trial ends unless you cancel it from your Website Auditor account.`
          : `The subscription starts automatically when the trial ends unless canceled at ${upgradeUrl}.`);
  } else if (sub.tier === "pro") {
    message = canceling
      ? `${label} subscription active but set to end${periodEnd ? ` on ${periodEnd}` : ""}. ${keepPlan}`
      : `${label} subscription active${periodEnd ? ` (renews ${periodEnd})` : ""} — all tools are unlocked.`;
  } else if (isFreeAuditCaller(deps, { tier: sub.tier, verified: true, freeAudit: sub.freeAudits === true })) {
    // A free ChatGPT, Claude or Antigravity account (WA_FREE_AUDITS=chatgpt, claude
    // or antigravity, and the API's free_audits): it CAN audit, so "audits are locked"
    // would be false, and a model that reads this before run_audit would not
    // call it. Same rule as gateAuditTool. It says what the allowance is and how much of it is
    // left (the API's facts; the sentence is left out when they cannot be had). Where answers may
    // make an offer (link style: the Claude connector, Antigravity) the trial follows; under info style (ChatGPT)
    // only where plans are described: no price, trial or "subscribe at".
    const facts = await fetchOfferFacts(deps, "check_upgrade_status");
    const promote = deps.config.upsellStyle !== "info";
    const allowance = allowanceSentence(facts);
    if (promote) offerLink = link(true);
    message =
      `${sub.status === "none" ? "No active plan" : `Plan not active (status: ${sub.status})`}, but this account ` +
      `can run run_audit and get_ai_visibility on a site the user asks about, and get_report for an audit it ran; ` +
      `those audits may check fewer AI engines than a full audit, and the result says which. ` +
      `${allowance ? `${allowance} ` : ""}get_recommendations ` +
      `lists the next steps from an audit on record. The other tools are not included in this account's current ` +
      `plan. ${plansAreDescribedAt(deps.config, undefined, upgradeUrl)}.` +
      // Not known whether this account may start one: the general terms, which promise it nothing. Known not: no trial is said.
      (!promote ? ""
        : trialKnown(facts) ? ` ${startTrial(facts, offerLink)}`
        : facts.trial_eligible !== false ? ` Pro starts at ${offerLink} (${trialTerms()}).`
        : "");
  } else if (deps.config.upsellStyle === "info") {
    // Never subscribed or lapsed, under info style: the account's own state
    // and where plans are described — no price, no trial, no "subscribe at"
    // (plansAreDescribedAt).
    //
    // "Locked" stays here, on a server that offers free audits too, and decided so it is not raised again: an
    // account the API marked (a lapsed subscriber included) is answered by the branch above, so it is only the
    // account the API did not mark that reaches this one, and this server's own gate (gateAuditTool) refuses an
    // audit to it, as the API does a pasted key or a connection made through another client. Saying the allowance
    // to it would promise what run_audit then refuses (tests/tools/freeAudits.test.ts pins it).
    message =
      `${sub.status === "none" ? "No active plan" : `Plan not active (status: ${sub.status})`} — audits and ` +
      `every other tool are locked, except get_recommendations, which still lists the next steps from an ` +
      `audit already on record. ${plansAreDescribedAt(deps.config, undefined, upgradeUrl)}.`;
  } else {
    // Never subscribed, or lapsed: what the trial is depends on the account (the API's facts: a trial
    // used in the last 12 months is not granted again), so it is said as the account's own, and as
    // the plain terms where the facts cannot be had. There is no "free API tier" sentence: a free
    // ChatGPT, Claude or Antigravity connection has an allowance, said above, and any other key has none.
    const facts = await fetchOfferFacts(deps, "check_upgrade_status");
    offerLink = link(true);
    const never = sub.status === "none";
    // (Locked on a free-audit server too, for the account the API did not mark: see the info branch above.)
    const locked = `audits and every other tool are locked, except get_recommendations, which still lists the next steps from an audit already on record.`;
    if (never) {
      message = `No active subscription — ${locked} ` + (
        trialKnown(facts)
          ? `${startTrial(facts, offerLink)}`
          : facts.trial_eligible === false
            ? `Subscribe at ${offerLink} — ${PRICE}, billed from today (a trial is only available if your last one began more than 12 months ago).`
            : `Start at ${offerLink} — 7-day free trial for eligible new customers, then ${PRICE}; ` +
              `starting requires adding a payment method and accepting the Terms, with no charge until the trial ends.`
      );
    } else {
      const trial = trialKnown(facts)
        ? `a 7-day free trial is available, with no charge until ${sayDate(facts.trial_charge_date)}`
        : facts.trial_eligible === false
          ? "a free trial is not available — your last one began within 12 months, so billing starts immediately"
          : "a free trial is only available if your last one began more than 12 months ago — otherwise billing starts immediately";
      message = `Subscription lapsed (status: ${sub.status}) — ${locked} ` +
        `Resubscribe at ${offerLink} (requires a payment method and accepting the Terms; ${trial}).`;
    }
  }

  const weekly = await weeklyRead.result();
  return ok({
    tier: sub.tier,
    ...(sub.tier === "pro" && sub.plan ? { plan: sub.plan } : {}),
    status: sub.status,
    current_period_end: periodEnd,
    cancel_at_period_end: canceling,
    upgrade_url: offerLink,
    message,
    ...weekly,
  });
}
