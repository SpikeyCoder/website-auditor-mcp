/**
 * Shared tool plumbing: dependency bundle, the normalized ToolResult union, and
 * the gating helpers that enforce auth / Pro / metering uniformly across tools.
 */
import { TOOL_CALL_BUDGET_MS } from "../config.js";
import type { FreeAuditsChannel, WaConfig } from "../config.js";
import type { WaApiClientLike } from "../api/client.js";
import type { SubscriptionProvider, TierResolution } from "../auth/entitlements.js";
import type { AuditCache } from "../auth/auditCache.js";
import type { ErrorCode } from "../api/errors.js";
import { WaApiError, isKeyRejection, FREE_AUDIT_LIMIT_REASON, validMonthlyReset, allowanceNote as allowanceNoteOf } from "../api/errors.js";
import { capStatesOffer } from "../config.js";
import { isPro } from "../auth/entitlements.js";
import { upgradeLink, tagSource, tagSite, tagCause, siteHostname, PRICE, plansAreDescribedAt, trialTerms } from "./upgrade.js";
import { oauthEnabled, wwwAuthenticateChallenge } from "../auth/oauth.js";
import type { EventSink } from "../telemetry/events.js";

export interface ToolDeps {
  client: WaApiClientLike;
  subscriptions: SubscriptionProvider;
  cache: AuditCache;
  config: WaConfig;
  /** Telemetry sink for P0 success-metric events (fire-and-forget). */
  events: EventSink;
  /**
   * Which entry point built these deps — stamped on telemetry events so the
   * dashboard can split the stdio channel (npx/.mcpb installs) from the hosted
   * HTTP endpoint. Optional: absent means a build predating the field (stdio).
   */
  transport?: "stdio" | "http";
  /**
   * Run before every tool call: brings PRICE up to date (refreshPriceIfStale
   * in tools/upgrade.ts). Set by the entry points; absent in tests, which
   * never touch the network.
   */
  refreshPrice?: () => Promise<unknown>;
  /**
   * HOW this request authenticated, which is not the same question as whether
   * the server has OAuth configured.
   *
   *   "oauth"    — an access token was introspected into a derived key
   *   "key"      — a `wa_` key was presented verbatim, or configured on the box
   *   undefined  — nothing was presented
   *
   * Load-bearing for the reconnect copy. Gating that on server-wide config
   * alone told a curl or Codex caller whose PASTED key was revoked that "there
   * is no key to paste — reconnect when prompted", handed them a challenge for
   * a login they never started, and dropped the API's own remediation text: the
   * byte-identical promise http.ts makes to exactly those callers, broken by a
   * message meant for somebody else. Per REQUEST, not per tenant — the bundle
   * is shared and cached, this is not.
   *
   * "unresolved_token": a bearer was presented, OAuth is on, and introspection
   * did not turn it into a key. That is not authenticated (no key, tier
   * "none"), but it is not a first visit either — it is a token that just
   * failed: issued seconds ago and not yet active (tokenExchange's 5s negative
   * cache exists for exactly that), expired or revoked, an introspection
   * outage, or a typo'd pasted key. Kept apart from "oauth" so nothing that
   * means "authenticated via OAuth" inherits it.
   */
  authVia?: "oauth" | "key" | "unresolved_token";
  /**
   * When this request reached the server (Date.now()), per REQUEST like
   * authVia: the tool call's budget runs from here, so the sign-in check made
   * before the tool is entered counts against it. Absent (stdio, tests), the
   * budget runs from when the tool is entered.
   */
  receivedAt?: number;
}

/** The time by which a tool call must answer: TOOL_CALL_BUDGET_MS from when its request arrived. */
export function toolDeadline(deps: Pick<ToolDeps, "receivedAt">, now: number = Date.now()): number {
  return Math.min(deps.receivedAt ?? now, now) + TOOL_CALL_BUDGET_MS;
}

export interface ToolError {
  code: ErrorCode;
  message: string;
  upgrade_url?: string;
  details?: unknown;
  /**
   * A PRO_REQUIRED's offer, worded for the tool that was blocked (upgradeOffer.ts,
   * added to the result where tool results are made: src/mcp/server.ts).
   */
  offer?: unknown;
  /**
   * The Mixed Auth challenge, when this error is the one that should open a
   * login. TRANSPORT METADATA, not part of the error contract: toCallResult
   * lifts it into the result's `_meta["mcp/www_authenticate"]` and strips it
   * from the payload, because the Apps SDK reads it there and the model has no
   * use for a header it cannot act on. See auth/oauth.ts.
   */
  wwwAuthenticate?: string;
}

export type ToolResult<T> = { ok: true; data: T } | { ok: false; error: ToolError };

/**
 * `details.reason` of a PRO_REQUIRED that gateProTool made: the account's verified plan does
 * not include the tool. It is what tells that answer (which upgradeOffer.ts words for the tool
 * that was blocked) from a PRO_REQUIRED the API itself sent (an Agency feature, a client site),
 * whose words are the API's and whose tool is not "part of Pro".
 */
export const PLAN_REQUIRED_REASON = "plan_required";

export function ok<T>(data: T): ToolResult<T> {
  return { ok: true, data };
}

/**
 * The step after "set WA_API_KEY", without which nothing changes — ON STDIO.
 *
 * `loadConfig(process.env)` runs once, at startup (src/index.ts), so a key set
 * while this server is running is invisible to it. Every message that tells
 * someone to set the key must carry this, or it describes a procedure that
 * ends with the identical error it began with — see tests/keyRequiresRestart.
 *
 * Reach it through keySetupNote rather than inlining it: on the hosted
 * transport the sentence is false, and the guard is the whole note, not this
 * half of it.
 */
export const RESTART_NOTE =
  "The key is read once at startup, so restart your MCP client after setting it " +
  "(in Claude Desktop: quit and reopen the app) — until then this server keeps using the old value.";

/**
 * Where the key goes, and what has to happen after — both transport-specific.
 *
 * RESTART_NOTE exists because a message ending at "set WA_API_KEY" describes an
 * incomplete procedure: the reader edits config, asks again, and gets the
 * byte-identical error they just acted on. On the hosted transport that whole
 * instruction is not merely incomplete, it is impossible. "This server's
 * config" is an env var on a box the reader has no access to, and restarting
 * their client changes nothing, because the key never came from startup env —
 * src/http.ts reads it from the Authorization or X-API-Key header of every
 * request.
 *
 * So the dead end the restart note was written to close reopened for hosted
 * callers, this time pointed at a machine they cannot log into. That path also
 * got MORE reachable in this PR, not less: an unexpanded placeholder Bearer now
 * normalizes to "no key", which is precisely the branch answering AUTH_REQUIRED.
 *
 * deps.transport already separates them — it has tagged tool_call telemetry
 * since the hosted entry point shipped. This is the first user-facing copy to
 * read it.
 */
export function keySetupNote(transport: ToolDeps["transport"]): string {
  return transport === "http"
    ? "On this server the key travels with the request: send it as `Authorization: Bearer wa_…` " +
        "or an `X-API-Key` header — in an MCP client that is the connector's authentication field. " +
        "It is read per request, so there is nothing to restart."
    : `Set it as WA_API_KEY in this server's config. ${RESTART_NOTE}`;
}

/**
 * Which Mixed Auth AUTH_REQUIRED this is, in `details` where the model can
 * branch on it (instructions.ts says how): not connected, expired, or
 * unverified. Only the first carries the price and the trial — it is the
 * moment the reader decides whether to connect; the others belong to someone
 * who signed in and may already be paying. Before this the instructions could not tell them apart and
 * answered both with "do not quote a price" — so a ChatGPT user first heard
 * about the subscription from the PRO_REQUIRED after connecting.
 *
 * not_connected is not always a first visit: a member whose chat sends no
 * credential gets it too (ALREADY_CONNECTED_NOTE), and the instructions give
 * that reader the note and the sample with no price.
 */
// Frozen: each is placed by reference into every error's `details`, so a
// consumer that wrote to one would change it for the rest of the process.
export const NOT_CONNECTED = Object.freeze({ connection: "not_connected" } as const);
export const CONNECTION_EXPIRED = Object.freeze({ connection: "expired" } as const);
/** A presented token that did not resolve — see ToolDeps.authVia "unresolved_token". */
export const CONNECTION_UNVERIFIED = Object.freeze({ connection: "unverified" } as const);

/**
 * The unverified answer's words, shared by the gated tools' AUTH_REQUIRED and
 * check_upgrade_status. Neither says "when prompted": check_upgrade_status
 * answers with a success and carries no challenge. One copy, because two had
 * already drifted. Reconnecting comes first because an expired token is the
 * commonest way here (introspection answers it active:false, like a token
 * seconds old). No "check the wa_ prefix": this reader is almost always in
 * ChatGPT, which has no key field, and a curl user with a typo can read the
 * README.
 */
export const UNVERIFIED_MESSAGE =
  `Website Auditor could not verify this conversation's connection. ` +
  `Reconnect Website Auditor, or if you only just connected, try again in a moment. ` +
  `get_sample_audit keeps working with no account at all in the meantime.`;

/** The note's opening question: how instructions.ts names the note below. */
export const ALREADY_CONNECTED_OPENING = "Already connected an account and still seeing this?";

/**
 * The way out for someone told "not connected" who already connected.
 *
 * Two remedies, because the hosts differ: in ChatGPT a chat begun before
 * connecting can keep sending no credential; in Codex or Cursor the cause is
 * a login to this server that did not take, fixed by signing in again.
 *
 * Support, 2026-11-02: a member connected twice and every call from the chat
 * they started before connecting still arrived with no credential. Nothing
 * here can tell that from a first visit (no credential is no credential), so
 * every answer to a request that carried no connection (details
 * "not_connected", or tier "none" over Mixed Auth) carries it: the gate's AUTH_REQUIRED
 * message, check_upgrade_status, and the body of the transport-level 401
 * (http.ts). Never a WWW-Authenticate description, the gate's or the 401's:
 * that drives the host's sign-in, where "start a new chat" would turn a
 * first-time visitor away from Connect. Not get_sample_audit either, an open
 * tool every first-time visitor is sent to. Worded as a condition, and placed
 * last, so a first-time visitor connects here rather than leaving.
 *
 * The surrounding copy says the REQUEST carried no connection, never that the
 * account has none: for this reader the second is false. One copy, as
 * UNVERIFIED_MESSAGE; instructions.ts names it by ALREADY_CONNECTED_OPENING
 * rather than restating it.
 */
export const ALREADY_CONNECTED_NOTE =
  `${ALREADY_CONNECTED_OPENING} Start a new chat and ask there ` +
  `(a chat begun before connecting may not use the connection), or sign in to Website Auditor again in your app.`;

export function err(
  code: ErrorCode,
  message: string,
  extra: { upgrade_url?: string; details?: unknown; wwwAuthenticate?: string } = {},
): ToolResult<never> {
  return { ok: false, error: { code, message, ...extra } };
}

/**
 * AUTH_REQUIRED for a presented token that did not resolve. No price: whoever
 * holds a token signed in (a first-timer saw the trial on the consent page),
 * and the likeliest causes — a token seconds old, an outage — are fixed by
 * trying again, not by buying anything.
 */
function connectionUnverified(config: WaConfig, upgradeUrl: string): ToolResult<never> {
  return err(
    "AUTH_REQUIRED",
    UNVERIFIED_MESSAGE,
    {
      upgrade_url: upgradeUrl,
      details: CONNECTION_UNVERIFIED,
      wwwAuthenticate: wwwAuthenticateChallenge(
        config,
        "The Website Auditor connection could not be verified. Reconnect to continue.",
      ),
    },
  );
}

/**
 * PRO_REQUIRED's words under info style: the feature is not in this account's
 * plan, and where plans are described — nothing more (plansAreDescribedAt).
 * Shared by gateProTool and fromApiError, because the API's own 403 texts
 * ("…or free trial is required", "needs Website Auditor Pro or a trial") would
 * otherwise reach a ChatGPT reader through a relayed error.
 */
function planNotIncludedMessage(config: WaConfig, site?: string): string {
  return `This tool is not included in this account's current Website Auditor plan. ` +
    `${plansAreDescribedAt(config, site)}. ` +
    `In the meantime get_sample_audit works without a plan and shows the exact output format.`;
}

/** The free audits an account gets a UTC month (website-auditor-api's FREE_MONTHLY_AUDITS): keep them in step. */
export const FREE_MONTHLY_AUDITS = 3;
/** The audits a day Pro includes (the portal's Pro card says the same): keep them in step. */
export const PRO_DAILY_AUDITS = 10;

const FREE_AUDITS_ASSISTANT: Readonly<Record<FreeAuditsChannel, string>> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  antigravity: "Google Antigravity",
};

/** The allowance as a clause, the one way every surface says it: "3 audits a month are free" (plural: tests/tools/freeAllowanceWording.test.ts pins the allowance above one). */
export const FREE_AUDITS_CLAUSE = `${FREE_MONTHLY_AUDITS} audits a month are free`;

/**
 * The allowance and what the plan adds to it, the sentence every surface that has free audits says in place of
 * "audits need a plan" (no full stop, so a caller can go on). The first half is the same on ChatGPT and Claude, and
 * so is who it is said of (freeAudience) and the rest it names: weekly tracking of a site "and more". Not "and the other tools": a free account has
 * get_recommendations, get_report for an audit it ran, check_upgrade_status and get_sample_audit too, so that would
 * be false; not tracking alone: that reads as the only difference, and it is not (the free audits check fewer AI
 * engines, and comparison, fixes, benchmarks and the growth plan are the plan's). The tool that is blocked, and the
 * free audits' own limits, are said by the PRO_REQUIRED answer for that tool. The words are what each directory
 * lets a surface say (see upgradeOffer.ts mayPromote):
 *   info (ChatGPT, OpenAI's plugin guidelines 5.1)  what the free audits leave out, which a plugin may explain:
 *                                                    no plan named, no price, no trial.
 *   neutral (the Claude connector's descriptions    what needs a subscription: the idiom its reviewed copy
 *   and instructions, which its review reads)       already uses ("Requires a Website Auditor subscription").
 *   otherwise (a link-style answer, and             what Pro adds, with `proTerms` (a price, a trial) after
 *   Antigravity's copy, statesTermsUpFront)          "Pro" where the answer states them.
 * `proTerms` is shown only in the last form: the other two never state a price or a trial, and ignore it. It says
 * no site scope (own site, any site): the API decides that, and run_audit's own answer says it.
 * tests/tools/offerParity.test.ts pins that every surface says the same allowance.
 */
export function freeAllowance(
  style: WaConfig["upsellStyle"],
  opts: { neutral?: boolean; proTerms?: string; channel?: FreeAuditsChannel } = {},
): string {
  const rest = "weekly tracking of a site and more";
  const free = `${FREE_AUDITS_CLAUSE} on ${freeAudience(style, opts.channel)}`;
  if (style === "info") return `${free}; ${rest} are not included in the free audits`;
  if (opts.neutral) return `${free}; ${rest} need a Website Auditor subscription`;
  return `${free}; Pro${opts.proTerms ? ` (${opts.proTerms})` : ""} adds ${rest}`;
}

/**
 * Whose connection has the free audits on a service of this style: an account without a plan (a member has more),
 * connected through the assistant the service is for (WA_FREE_AUDITS gives each its own channel, config.freeAuditsChannel).
 * website-auditor-api grants them to a connection made through ChatGPT, Claude or Google Antigravity and to no other
 * client, so Cursor, Codex and a command-line client that reach the same URL are not who the sentence is about, and
 * it does not say they are. A caller that does not say which channel gets the style's own: ChatGPT on the info-style
 * service, else Claude.
 */
export function freeAudience(
  style: WaConfig["upsellStyle"],
  channel: FreeAuditsChannel = style === "info" ? "chatgpt" : "claude",
): string {
  return `an account connected through ${FREE_AUDITS_ASSISTANT[channel]} that has no plan`;
}

/**
 * Whether the free audits are the truth for the caller of this request, and so may be said to it: the server
 * offers them (config.freeAudits, only the hosted services) and the caller is not on a pasted
 * key, which never has them (website-auditor-api grants free audits to an OAuth connection made through ChatGPT,
 * Claude or Antigravity and to nothing else). A caller with nothing connected yet counts: connecting is how they get them, and
 * so does one whose token did not resolve (authVia "unresolved_token"), told to reconnect: a caller that returns
 * the reconnect answer first does not reach this.
 * Everywhere else (npm, stdio, the Claude desktop extension, a key) an audit does need a plan, and says so.
 * It is not whether this account is eligible: the API decides that, and run_audit's own answer says it.
 *
 * Decided, so it is not raised again: the surfaces that build words from a flag do not share one predicate, each
 * uses the narrowest it can know (descriptionFor only the flag, buildInstructions the flag and Mixed Auth, a reply
 * the request); free audits run only over an OAuth connection (isFreeAuditCaller), so a server with the flag and no
 * OAuth cannot grant them on any surface, and that misconfiguration is not papered over here. Nor is the tier asked:
 * get_sample_audit looks none up by design, and the sentence it replaced ("you need a plan") was as tier-blind.
 */
export function freeAllowanceApplies(deps: Pick<ToolDeps, "config" | "transport" | "authVia">): boolean {
  // OAuth is what free audits run over (isFreeAuditCaller): a server with the flag and no OAuth cannot grant them.
  return deps.config.freeAudits === true && deps.transport === "http" && oauthEnabled(deps.config) && deps.authVia !== "key";
}

function freeLimitKind(details: unknown): "cadence" | "daily_cap" | "monthly_cap" {
  const limit = (details as { limit?: unknown } | undefined)?.limit;
  return limit === "cadence" || limit === "monthly_cap" ? limit : "daily_cap";
}

function freeLimitResetsAt(details: unknown): string | undefined {
  // (The client has checked it; a WaApiError built elsewhere is checked here, the same way.)
  return validMonthlyReset((details as { resets_at?: unknown } | undefined)?.resets_at);
}

/**
 * A free audit refused for its account's limit. The daily cap and the rhythm
 * check get the neutral plan reply and the same plans link as any plan
 * boundary (info style, the page OpenAI already reviewed; the portal on the
 * Claude connector), worded for what is true of an audit: the audits this
 * account's current plan includes are used for now. The monthly cap names its
 * reset date, and then splits by channel (capStatesOffer): info style (the
 * hosted ChatGPT server), and neutral copy off the claude link channel without
 * Antigravity's free audits, say only where plans are described; npm/stdio, the
 * hosted Claude connector and Antigravity's service state the Pro offer and its
 * link.
 */
function freeAuditLimitMessage(
  config: WaConfig,
  site?: string,
  limit: "cadence" | "daily_cap" | "monthly_cap" = "daily_cap",
  resetsAt?: string,
  upgradeUrl?: string,
): string {
  if (limit === "cadence") {
    return `This account's current Website Auditor plan limits how quickly audits can run; try again in a minute. ` +
      `${plansAreDescribedAt(config, site)}.`;
  }
  if (limit === "monthly_cap") {
    const used = `The ${FREE_MONTHLY_AUDITS} free audits included this month are used; ` +
      `they reset ${resetsAt ? `on ${formatUtcDate(resetsAt)} (UTC)` : "at the start of next month (UTC)"}.`;
    // The hosted ChatGPT server (info style) says what is true and where plans are described, and nothing
    // more: OpenAI's guidelines forbid in-app promotion. The Claude connector states the offer (capStatesOffer).
    if (!capStatesOffer(config)) {
      return `${used} ${plansAreDescribedAt(config, site)}. ` +
        `In the meantime get_sample_audit works without a plan and shows the exact output format.`;
    }
    // Everywhere else the offer is stated, with the link the caller can follow: fromApiError passes its capOfferLink,
    // the same link as the reply's upgrade_url; a caller that passes none still gets the offer, on the configured link.
    const link = upgradeUrl ?? capOfferLink(config, site);
    return `${used} Website Auditor Pro includes ${PRO_DAILY_AUDITS} audits a day (${trialTerms()}). Upgrade to Pro: ${link} . ` + // (the space keeps the link a token of its own, as in the AUTH_REQUIRED text)
      `In the meantime get_sample_audit works without a plan and shows the exact output format.`;
  }
  return `The audits included in this account's current Website Auditor plan are used for now. ` +
    `${plansAreDescribedAt(config, site)}. ` +
    `In the meantime get_sample_audit works without a plan and shows the exact output format.`;
}

/**
 * The monthly cap's offer link, where the cap states the offer (capStatesOffer): the API's Pro link, else the
 * configured one, asking for the Pro paywall (plan=pro, unless the link names a plan of its own: an operator's choice,
 * kept as tracedLink keeps it) and tagged with its cause (mcp-limit) exactly as tracedLink
 * builds the offer's own upgrade_url, so a checkout from a spent allowance can be told from one any other link
 * brought. fromApiError does not know the tool, so this fallback carries no tool= (withUpgradeOffer, which every
 * served tool's reply passes through, replaces it with the traced link that does). The reply's text and its
 * upgrade_url carry this same link.
 */
function capOfferLink(config: WaConfig, site?: string, apiLink?: string): string {
  let base = tagCause(apiLink ?? config.upgradeUrl, "mcp-limit");
  try {
    const u = new URL(base);
    if (!u.searchParams.has("plan")) u.searchParams.set("plan", "pro");
    base = u.toString();
  } catch {
    /* not a URL: used as it is */
  }
  return tagSite(base, site, config);
}

/**
 * The link without its Pro paywall request (plan=pro), unless the operator's own configured link asks
 * for it (then it is theirs, not the API's), or as it was if it is not a URL.
 */
function withoutProPlan(url: string, configured: string): string {
  try {
    const u = new URL(url);
    if (u.searchParams.get("plan") !== "pro" || new URL(configured).searchParams.get("plan") === "pro") return url;
    u.searchParams.delete("plan");
    return u.toString();
  } catch {
    return url;
  }
}

/** "December 1, 2026" for an ISO instant, read in UTC. */
function formatUtcDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" });
}

/**
 * The API's 404 for "no audit of this site on record" (GET /api/recommendations,
 * GET /api/report and the growth-plan route behind get_gtm_plan), as the caller
 * should read it: NOT_FOUND, not a service failure. Matched on the API's
 * sentence as well as the status, because a 404 can also mean an unmounted
 * route or an edge in front of the API, and sending that caller to run_audit
 * spends an audit and changes nothing (see the long note in getGtmPlan.ts).
 */
export function isNoAuditOnRecord(e: unknown): boolean {
  return e instanceof WaApiError && e.status === 404 && /no audit on record/i.test(e.message);
}

/**
 * NOT_FOUND for a site with no audit on record. What the caller can do about
 * it depends on the plan, because run_audit is a Pro tool, except for a free
 * ChatGPT account (isFreeAuditCaller), which is told to run it as a Pro caller
 * is: a caller whose plan does not include it is not told to run one (that is
 * a dead end that ends in PRO_REQUIRED). The tier is resolved as the gates do (cached). A tier
 * that cannot be verified (an outage) is not treated as a plan boundary, so
 * that caller is told to run the audit, as gateProTool does not refuse them.
 *
 * Under info style the non-Pro wording is planNotIncludedMessage's: no price,
 * no trial, only where plans are described.
 */
export async function noAuditYet(deps: ToolDeps, site: string): Promise<ToolResult<never>> {
  // The hostname only; a value that is not one is not echoed back.
  const host = siteHostname(site) ?? "that site";
  // A failed lookup must not turn this answer into a thrown error: it reads
  // as an unverifiable tier, the same as an outage the provider reports itself.
  const resolved = await deps.subscriptions.resolve(deps.config.apiKey).catch(() => ({ tier: "free" as const, verified: false }));
  // A free ChatGPT account (isFreeAuditCaller) can run the audit, so it is
  // told to, as a Pro caller is.
  if (isPro(resolved.tier) || !resolved.verified || isFreeAuditCaller(deps, resolved)) {
    return err("NOT_FOUND", `No audit of ${host} is on record yet. Run run_audit for ${host} first, then ask again.`);
  }
  const upgradeUrl = upgradeLink(deps.config, site);
  const sample = "get_sample_audit works without a plan and shows the exact output format.";
  const head = `No audit of ${host} is on record yet, and running one is not included in this account's current Website Auditor plan.`;
  if (deps.config.upsellStyle === "info") {
    return err("NOT_FOUND", `${head} ${plansAreDescribedAt(deps.config, site)}. ${sample}`, { upgrade_url: upgradeUrl });
  }
  return err(
    "NOT_FOUND",
    `No audit of ${host} is on record yet, and running one requires an active Website Auditor subscription (${trialTerms()}). ` +
      `Subscribe at ${upgradeUrl}. ${sample}`,
    { upgrade_url: upgradeUrl },
  );
}

/** AUTH_REQUIRED for a connection that existed and has expired: reconnect, no price. */
function connectionExpired(config: WaConfig, upgradeUrl: string): ToolResult<never> {
  return err(
    "AUTH_REQUIRED",
    `The Website Auditor connection for this conversation has expired. ` +
      `Reconnect when prompted — there is no key to paste. ` +
      `get_sample_audit keeps working with no account at all in the meantime.`,
    {
      upgrade_url: upgradeUrl,
      details: CONNECTION_EXPIRED,
      wwwAuthenticate: wwwAuthenticateChallenge(
        config,
        "The Website Auditor connection expired. Reconnect to continue.",
      ),
    },
  );
}

/**
 * Map a thrown WaApiError (or unknown error) to a ToolError result.
 *
 * `site` is the calling tool's domain/url argument, when it has one: any
 * upgrade link this emits carries its hostname for the portal to name (see
 * tagSite), exactly as gateProTool's does. The API's own `upgrade_url` gets
 * it too — the API does not know which site the MCP was asked about.
 */
export function fromApiError(
  e: unknown,
  config: WaConfig,
  transport?: ToolDeps["transport"],
  authVia?: ToolDeps["authVia"],
  site?: string,
): ToolResult<never> {
  if (e instanceof WaApiError) {
    // Under Mixed Auth a key rejection means the CONNECTION died, not that a
    // pasted key went bad — and this is where that actually surfaces, which
    // gateProTool's matching branch does not cover.
    //
    // The reason is DefaultSubscriptionProvider's outage rule: on a failed
    // lookup it returns the last-known cached tier BEFORE testing for a key
    // rejection (entitlements.ts), and the cache entry is honored even once
    // expired. So a derived key that dies after one successful call keeps
    // resolving "pro", the gate passes, and the tool's own request is what
    // 401s. gateProTool's branch only catches the cold-cache case — a
    // connection that was never used before it expired.
    //
    // Without this, the commonest expiry path answered "This API key has been
    // revoked. Generate a new key from the admin portal" to somebody who never
    // had a key to replace, and no login was re-offered.
    // authVia, not just the server's configuration: a pasted key that was
    // revoked is a pasted key, and its reader needs the upstream remediation —
    // not an invitation to reconnect a connection they never made.
    if (
      transport === "http" &&
      authVia === "oauth" &&
      oauthEnabled(config) &&
      isKeyRejection(e.code)
    ) {
      return connectionExpired(config, upgradeLink(config, site));
    }
    // OVER_QUOTA is deliberately NOT in this list. It is the shared daily audit
    // cap, which only a subscriber can reach (there is no free API tier), so an
    // upgrade link there sells someone their own plan. See the 429 branch in
    // api/client.ts. These two ARE plan boundaries: no key, or no subscription.
    // isKeyRejection, not a code list: a new rejection code must not be able to
    // silently lose the signup link that gets the reader out of the problem.
    const attachUpgrade = isKeyRejection(e.code) || e.code === "PRO_REQUIRED";
    // Tagged HERE rather than by the call sites (they pass the whole config),
    // so no tool can emit an unattributed signup link — see tagSource in
    // upgrade.js. The API's own upgrade_url is tagged too: a 401 followed to
    // the portal is an MCP-driven signup however the link was made.
    //
    // Under "info" style the API's own link is REPLACED, not passed through:
    // the API always answers with the portal, which is exactly the checkout
    // link the style exists to keep out of responses. A link still appears
    // whenever one would have (attachUpgrade or an API-provided URL) — it just
    // points at the informational page (upgradeLink is style-aware).
    const wouldCarryLink = e.upgradeUrl !== undefined || attachUpgrade;
    const freeLimit = (e.details as { reason?: unknown } | undefined)?.reason === FREE_AUDIT_LIMIT_REASON;
    const limitKind = freeLimit ? freeLimitKind(e.details) : undefined;
    // Where the cap is informational (the hosted ChatGPT server: capStatesOffer), the reply never carries the Pro
    // paywall link (plan=pro), however the error was built.
    const offered = e.upgradeUrl !== undefined && limitKind === "monthly_cap" && !capStatesOffer(config)
      ? withoutProPlan(e.upgradeUrl, config.upgradeUrl)
      : e.upgradeUrl;
    const target =
      config.upsellStyle === "info"
        ? wouldCarryLink
          ? upgradeLink(config, site)
          : undefined
        : (offered ?? (attachUpgrade ? config.upgradeUrl : undefined));
    // The upstream message is replaced under info style for the same reason
    // the link is: the API's 403 texts name the trial.
    // The API's note on the daily allowance ("was not consumed", or "could
    // not be refunded … still counts toward it") is kept: it is what a caller
    // needs before retrying, and it says nothing about plans.
    const allowanceNote = allowanceNoteOf(e.message);
    // Only the monthly cap has a reset: read once, the message and `details` say the same.
    const resetsAt = limitKind === "monthly_cap" ? freeLimitResetsAt(e.details) : undefined;
    // A free audit's own limit is worded here, not by the API's sentence (which
    // cannot tell the limits apart): "used for now", "wait a minute" for the
    // rhythm check, and for the monthly cap its reset date (and, wherever
    // capStatesOffer, the Pro offer: freeAuditLimitMessage).
    const withNote = (m: string) => m + (allowanceNote ? ` ${allowanceNote}` : "");
    // Where the monthly cap states the offer, its text and its upgrade_url carry one link.
    const capLink = e.code === "PRO_REQUIRED" && limitKind === "monthly_cap" && capStatesOffer(config)
      ? capOfferLink(config, site, e.upgradeUrl)
      : undefined;
    const message = e.code === "PRO_REQUIRED" && freeLimit
      ? withNote(freeAuditLimitMessage(config, site, limitKind, resetsAt, capLink))
      : config.upsellStyle === "info" && e.code === "PRO_REQUIRED"
        ? withNote(planNotIncludedMessage(config, site))
        : e.message;
    // The reset the message states and the one in `details` are the same: an unusable one, or one on a
    // limit that has none, is dropped from both.
    let details = e.details;
    if (freeLimit && details && typeof details === "object" && "resets_at" in details && !resetsAt) {
      const { resets_at: _dropped, ...rest } = details as Record<string, unknown>;
      details = rest;
    }
    return err(e.code, message, {
      upgrade_url: capLink ?? (target === undefined ? undefined : tagSite(tagSource(target), site, config)),
      details,
    });
  }
  return err("UPSTREAM_ERROR", e instanceof Error ? e.message : "Unexpected error.");
}

/**
 * Gate a tool that needs an account — a key, or under Mixed Auth a connected
 * login — but not a subscription. Returns a ToolError result to short-circuit,
 * or null to proceed.
 *
 * Refuses exactly two states: no key at all (AUTH_REQUIRED, with the OAuth
 * challenge where Mixed Auth is on) and a key the API rejected (INVALID_KEY
 * and its siblings — never an upsell; see below). Every other tier, verified
 * or not, proceeds: the API decides what a key without Pro gets. Used by
 * get_recommendations, which the API answers for any key since
 * website-auditor-api #131 (card 227); gateProTool runs it first, so both
 * gates say the same thing about a missing or bad key.
 *
 * `site`: see gateProTool.
 */
export async function gateKeyedTool(
  deps: ToolDeps,
  resolved?: TierResolution,
  site?: string,
): Promise<ToolResult<never> | null> {
  const { tier, message, rejection } = resolved ?? await deps.subscriptions.resolve(
    deps.config.apiKey,
  );
  const upgradeUrl = upgradeLink(deps.config, site);

  if (tier === "none") {
    // One tier, two different problems, and under Mixed Auth they need opposite
    // advice. Without OAuth the reader configures a key by hand, which is what
    // this message has always assumed and what keySetupNote explains. WITH it,
    // nobody pastes a key anywhere — the host offers a login and the account
    // behind it carries the key — so "create a key and restart your client"
    // describes a procedure that does not exist on that surface, addressed to
    // someone who never saw a config file.
    //
    // Every AUTH_REQUIRED that carries the challenge is gated on oauthEnabled.
    // Emitting it without the declarative half would point the host at an
    // authorization server it cannot discover; see auth/oauth.ts for why half a
    // Mixed Auth setup fails silently.
    //
    // A token was presented and did not resolve (http.ts credentialFor): not a
    // first visit, so not the first-visit pitch.
    if (deps.transport === "http" && deps.authVia === "unresolved_token" && oauthEnabled(deps.config)) {
      return connectionUnverified(deps.config, upgradeUrl);
    }
    if (deps.transport === "http" && oauthEnabled(deps.config)) {
      return err(
        "AUTH_REQUIRED",
        `This tool needs a connected Website Auditor account, and this request arrived without one. ` +
          `Connect one when prompted — there is no key to paste. ` +
          `Meanwhile get_sample_audit needs no account at all and returns a full report in the real output format. ` +
          (deps.config.upsellStyle === "info"
            // No price or trial: see plansAreDescribedAt.
            // The space before each stop keeps the URL a token of its own now
            // that a sentence follows it.
            // Where the account will have free audits (freeAllowanceApplies) it is told what they are, not that
            // audits need a plan: the first thing a visitor reads before connecting.
            ? (freeAllowanceApplies(deps)
              ? `${freeAllowance(deps.config.upsellStyle)}. ${plansAreDescribedAt(deps.config, site)} .`
              : `Audits also need a Website Auditor plan on the connected account. ${plansAreDescribedAt(deps.config, site)} .`)
            : (freeAllowanceApplies(deps)
              ? `${freeAllowance(deps.config.upsellStyle, { proTerms: trialTerms(), channel: deps.config.freeAuditsChannel })}. ${plansAreDescribedAt(deps.config, site)} .`
              : `Audits also require an active subscription on the connected account (${trialTerms()}): ${upgradeUrl} .`)) +
          // Last, as a condition: the way out for the reader it is for, after
          // everything a first-time visitor needs.
          ` ${ALREADY_CONNECTED_NOTE}`,
        {
          upgrade_url: upgradeUrl,
          details: NOT_CONNECTED,
          wwwAuthenticate: wwwAuthenticateChallenge(
            deps.config,
            // Not the note: this description drives the host's linking card,
            // where "start a new chat" would turn a first-time visitor away
            // from the Connect button.
            "Connect a Website Auditor account to use this tool.",
          ),
        },
      );
    }
    return err(
      "AUTH_REQUIRED",
      `This tool requires a Website Auditor API key, but none is configured. ` +
        `Try get_sample_audit instead — it needs no key and shows exactly what a real audit returns. ` +
        (deps.config.upsellStyle === "info"
          ? `Auditing real domains needs a Website Auditor plan and an API key from it. ` +
            `${plansAreDescribedAt(deps.config, site)}. ${keySetupNote(deps.transport)}`
          : `To audit real domains, subscribe (${trialTerms()}) and create a key at ${upgradeUrl} . ${keySetupNote(deps.transport)}`),
      { upgrade_url: upgradeUrl },
    );
  }

  // The KEY was rejected, which is not the same as having no subscription and
  // must not be answered with an upsell — most revoked keys belong to people who
  // are currently paying and revoked their own key (rotated it, or killed a
  // leaked one). Telling them to subscribe cannot fix their problem.
  //
  // A lapsed subscriber never reaches here: cancelling does not revoke keys, so
  // their key stays valid — gateProTool's Pro check then answers PRO_REQUIRED,
  // and a key-only tool (get_recommendations) is answered by the API itself.
  //
  // The exception is someone whose key is revoked AND whose subscription has
  // lapsed. Minting a key requires an active subscription (requireProSession on
  // POST /api/keys), so "create a new key" alone would send them to a paywall
  // they weren't warned about — hence stating both, in the order they must
  // happen. The API's own remediation text is passed through, not replaced.
  if (tier === "invalid") {
    // Under Mixed Auth this is almost never a pasted key gone bad — it is the
    // OAuth-derived key having expired or been revoked, and that key was never
    // something the reader typed. The stock copy below tells them to create a
    // replacement in the portal, which is advice for a credential they do not
    // have and cannot act on; what they actually need is the login re-offered.
    //
    // Reachable through no fault of theirs, too: the hosted transport caches a
    // resolved key for 60s, so a derived key that expires inside that window
    // sends the next call upstream with a dead credential and lands exactly
    // here. The challenge turns that into a reconnect instead of a dead end.
    if (deps.transport === "http" && deps.authVia === "oauth" && oauthEnabled(deps.config)) {
      return connectionExpired(deps.config, upgradeUrl);
    }
    // The upstream message already carries the "generate a new key" instruction,
    // so only the portal URL and the subscription caveat are added — restating
    // it produced "Generate a new key from the admin portal. Create a
    // replacement at …", which reads like two different steps.
    const base =
      message ?? "This Website Auditor API key is not valid — it may have been revoked.";
    // Same sentence in every case; only the CODE splits, and `rejection`
    // already IS the code — resolve() decided it from the prefix or from the
    // API's own `reason`, so there is nothing to re-derive here.
    //
    // Reading a paste error as "a customer is locked out" costs a support
    // panic; reading the reverse costs a customer. INVALID_KEY remains the
    // fallback for an API that has not shipped the field yet.
    return err(
      rejection ?? "INVALID_KEY",
      (deps.config.upsellStyle === "info"
        // Most revoked keys belong to paying members who rotated them (see
        // above), so: where a replacement comes from, not what a plan is.
        ? `${base} Create a replacement key from your Website Auditor account, then replace the key. ` +
          `${keySetupNote(deps.transport)}`
        // No price: this reader is most likely a member, who may still be on
        // an earlier price than a new signup pays.
        : `${base} Portal: ${upgradeUrl} — creating a key needs an active subscription, ` +
          `so if yours has lapsed, resubscribe there first. Then replace the key. ${keySetupNote(deps.transport)}`),
      { upgrade_url: upgradeUrl },
    );
  }

  return null;
}

/**
 * Gate a subscription-required tool. Returns a ToolError result to
 * short-circuit, or null to proceed.
 *
 * Since website-auditor-api PR #17 there is no free API tier for audits: every
 * key-authed capability but one requires an active/trialing subscription, so
 * this pre-flight applies to every tool except check_upgrade_status (which
 * reports standing with any valid key) and get_recommendations (which the API
 * answers for any key — see gateKeyedTool). Blocking client-side saves the
 * wasted round-trip the server would 403 anyway.
 *
 * The PRO_REQUIRED it returns is the FALLBACK wording: where tool results are made (src/mcp/server.ts)
 * withUpgradeOffer rewrites it for the tool that was blocked and adds `offer`, so this text is what a caller
 * that runs a handler directly sees, not what a user reads.
 *
 * Distinguishes a *verified* non-Pro tier (definitive "not subscribed" →
 * PRO_REQUIRED with the upgrade path) from an *unverified* one (the subscription
 * service was unreachable and we defaulted to free → SUBSCRIPTION_UNVERIFIED, a
 * retryable signal) so a genuine subscriber isn't wrongly told to upgrade
 * during an outage. No key at all is AUTH_REQUIRED, not an upsell.
 *
 * `site` is the tool's domain/url argument, raw, for tools that have one; a
 * tool about no particular site (list_tracked_sites) passes nothing. Every
 * link this returns then carries `site=<hostname>` (tagSite), so the portal
 * page a ChatGPT user lands on names the site they asked about — usually
 * before any audit of it has run, since this gate is what stops it. Only the
 * URL changes: the words are the same with or without a site, under both
 * upsell styles.
 */
export async function gateProTool(
  deps: ToolDeps,
  site?: string,
  /** A resolution the caller already holds, so a failing lookup is not made twice. */
  already?: TierResolution,
): Promise<ToolResult<never> | null> {
  const resolved = already ?? await deps.subscriptions.resolve(deps.config.apiKey);
  if (isPro(resolved.tier)) return null;

  const keyed = await gateKeyedTool(deps, resolved, site);
  if (keyed) return keyed;

  const { verified } = resolved;
  const upgradeUrl = upgradeLink(deps.config, site);

  if (!verified) {
    return err(
      "SUBSCRIPTION_UNVERIFIED",
      "Couldn't verify your Website Auditor subscription right now — the subscription service was unreachable. This is a temporary issue, not a downgrade: please try again in a moment.",
      { upgrade_url: upgradeUrl },
    );
  }

  if (deps.config.upsellStyle === "info") {
    // The allowed form only (plansAreDescribedAt): this feature is not in the
    // account's current plan, and where plans are described.
    return err("PRO_REQUIRED", planNotIncludedMessage(deps.config, site), { upgrade_url: upgradeUrl, details: { reason: PLAN_REQUIRED_REASON } });
  }
  // (Unchanged where free audits exist, and decided so it is not raised again: this is the fallback a handler run directly
  // returns, and the reply a user reads is withUpgradeOffer's, worded for the tool that was blocked. The list is what
  // Pro unlocks, not a claim that an account without a plan cannot audit.)
  return err(
    "PRO_REQUIRED",
    `This tool requires an active Website Auditor subscription (${trialTerms()}). ` +
      `Subscribe at ${upgradeUrl} to unlock audits, AI-visibility checks, monitoring, deltas, benchmarks and competitor comparison. ` +
      `In the meantime get_sample_audit works with no subscription and shows the exact output format.`,
    { upgrade_url: upgradeUrl, details: { reason: PLAN_REQUIRED_REASON } },
  );
}

/**
 * Whether this caller may run the free audit: the flag (config.freeAudits),
 * a verified free tier the API marks eligible (TierResolution.freeAudit), over
 * HTTP through an OAuth connection. gateAuditTool admits on it; noAuditYet
 * reads it so it never tells such a caller that running an audit is not
 * included.
 */
export function isFreeAuditCaller(deps: ToolDeps, resolved: TierResolution): boolean {
  return (
    deps.config.freeAudits === true &&
    resolved.tier === "free" &&
    resolved.verified &&
    resolved.freeAudit === true &&
    deps.transport === "http" &&
    deps.authVia === "oauth"
  );
}

/**
 * The gate for the three tools a free ChatGPT account may use on its own site
 * (run_audit, get_ai_visibility, get_report). `free: true` means the caller has
 * no plan but the API says this account is a ChatGPT connection's, and the
 * audit it asks for is a free one.
 *
 * Every condition is required: the flag (config.freeAudits, only the hosted
 * ChatGPT service sets it), the hosted transport reached by an OAuth
 * connection (a pasted key is never free), a verified free tier, and the API's
 * own word on the account (TierResolution.freeAudit). Anything else falls to
 * gateProTool, unchanged. The API checks again; this decides only what the
 * tool offers.
 */
export async function gateAuditTool(
  deps: ToolDeps,
  site?: string,
): Promise<{ gate: ToolResult<never> | null; free: boolean }> {
  let resolved: TierResolution | undefined;
  if (deps.config.freeAudits) {
    resolved = await deps.subscriptions.resolve(deps.config.apiKey);
    if (isFreeAuditCaller(deps, resolved)) {
      return { gate: null, free: true };
    }
  }
  return { gate: await gateProTool(deps, site, resolved), free: false };
}
