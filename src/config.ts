/**
 * Configuration for the Website Auditor MCP server.
 *
 * All values come from environment variables (set in the MCP client's server
 * config). See `.env.example` for the full list. The MCP is a thin wrapper over
 * the SpikeyCoder/website-auditor-api service, so the important knobs are the
 * API base URL and the per-user API key.
 */

// "invalid" is a resolved state, not a tier the user can hold: the key was
// definitively rejected (revoked/unknown). Kept distinct from "free" so the Pro
// gate can tell a paying customer to replace their key instead of telling them
// to buy a subscription they already have.
export type Tier = "none" | "free" | "pro" | "invalid";

/**
 * How auth/upgrade surfaces talk about the paid plan.
 *
 *   "link" — the default, and the behavior every existing install has: errors
 *            and instructions carry the sign-up/portal link (WA_UPGRADE_URL).
 *   "info" — for deployments under OpenAI's app rules, which forbid a plugin
 *            to display plans, advertise pricing or trials, or promote
 *            upgrades, while allowing it to say a feature is not in the
 *            current plan and to link an informational plans page. No price
 *            and no trial anywhere (tools/upgrade.ts plansAreDescribedAt),
 *            and every link points at `upsellInfoUrl` — checkout links and
 *            trial-naming messages the API itself returns are replaced too.
 */
export type UpsellStyle = "link" | "info";

/**
 * How a hosted server asks a caller with no usable credential to sign in, when
 * a protected tool is called. Only meaningful over HTTP with Mixed Auth on.
 *
 *   "result" — the default, and what the ChatGPT server serves: a 200 tool
 *              result (AUTH_REQUIRED) carrying the challenge in
 *              `_meta["mcp/www_authenticate"]`, which is where the OpenAI Apps
 *              SDK reads it.
 *   "http"   — for Claude, which starts sign-in ONLY when the HTTP request
 *              itself fails with 401 and a WWW-Authenticate header, and
 *              ignores the header on a 200 ("lazy authentication",
 *              claude.com/docs/connectors/building/lazy-authentication). A 200
 *              AUTH_REQUIRED there reaches the model as text and the user never
 *              gets a Connect button.
 */
export type AuthChallenge = "result" | "http";

/**
 * How tool descriptions and the server instructions talk about the plan.
 *
 *   "full"    — the default: every gated description carries the price, the
 *               trial and a pointer to get_sample_audit (see proSuffix in
 *               tools/registry.ts).
 *   "neutral" — for Anthropic's connector directory, whose review rejects tool
 *               descriptions that "promote products and services" or tell
 *               Claude to call tools the user didn't request. Descriptions say
 *               only that a subscription is needed. Whatever the paywall
 *               ANSWERS say is left to upsellStyle, which governs them: under
 *               "link" (the Claude box) they state the price and the trial
 *               when a caller actually meets one; under "info" they state
 *               neither.
 */
export type ToolCopy = "full" | "neutral";

/**
 * Which surface a dashboard link in a reply was handed out on. It becomes the
 * first half of the link's `src` label (`<channel>-<tool>`, see
 * tools/dashboardLink.ts), so the dashboard can tell a ChatGPT arrival from a
 * Claude one. A closed set on purpose: the value lands in a URL and in the
 * dashboard's counters, so anything unrecognised reads as the default.
 *   mcp     — default; local installs and any service that sets nothing
 *   chatgpt — the hosted ChatGPT service
 *   claude  — the hosted Claude service
 */
export type LinkChannel = "mcp" | "chatgpt" | "claude";

/** The assistants whose connections website-auditor-api gives free audits to (its FREE_CHANNELS). */
export type FreeAuditsChannel = "chatgpt" | "claude" | "antigravity";

export interface WaConfig {
  /** Base URL of the website-auditor-api portal (the service we wrap). */
  apiBaseUrl: string;
  /** Base URL of website-auditor.io, used to build shareable report links. */
  siteUrl: string;
  /** Per-user API key (starts with `wa_`). Undefined ⇒ unauthenticated. */
  apiKey?: string;
  /** Where callers are sent to subscribe/upgrade. Surfaced in error payloads. */
  upgradeUrl: string;
  /** See UpsellStyle. Default "link". */
  upsellStyle: UpsellStyle;
  /**
   * The informational page "info"-style deployments link to instead of the
   * portal. Defaults to the site homepage; never defaults to `upgradeUrl` —
   * that default is the checkout the style exists to avoid.
   */
  upsellInfoUrl: string;
  /** See AuthChallenge. Absent means "result". */
  authChallenge?: AuthChallenge;
  /** See ToolCopy. Absent means "full". */
  toolCopy?: ToolCopy;
  /** See LinkChannel. Absent means "mcp". */
  linkChannel?: LinkChannel;
  /**
   * Free audits in ChatGPT (WA_FREE_AUDITS=chatgpt), in Claude's connector
   * (WA_FREE_AUDITS=claude) and in Google Antigravity (WA_FREE_AUDITS=antigravity):
   * an account connected through that assistant
   * without a plan may run run_audit, get_ai_visibility and get_report on its
   * own site. On only for "chatgpt" (any case) on an info-style server (the
   * hosted ChatGPT service), "claude" on a link-style server whose link
   * channel is claude (the hosted Claude service), or "antigravity" on a
   * link-style, neutral-copy server on the default link channel (the hosted
   * agents service), so no value turns it on for another's service, and an
   * npm/stdio install, which has no OAuth, can never grant one.
   * The API decides who is eligible (website-auditor-api FREE_CHATGPT_AUDITS,
   * FREE_CLAUDE_AUDITS, FREE_ANTIGRAVITY_AUDITS); this only lets the tools offer it. Absent means off.
   */
  freeAudits?: boolean;
  /**
   * Whose free audit this service offers when `freeAudits` is on: the
   * WA_FREE_AUDITS value it was turned on with. The API's grant names its
   * channel too, and the client takes only a matching one (api/client.ts).
   */
  freeAuditsChannel?: FreeAuditsChannel;
  /**
   * Timeout (ms) for calls to the API portal other than audits, which follow
   * auditTimeoutMs; it is that timeout's floor, and how much of a tool call's
   * budget a competitor audit must still have to be started.
   */
  requestTimeoutMs: number;
  /**
   * Timeout (ms) for one audit on run_audit and get_ai_visibility
   * (WA_AUDIT_TIMEOUT_MS; by default as long as a tool call's budget allows,
   * TOOL_CALL_BUDGET_MS - AFTER_AUDIT_MS). Longer than requestTimeoutMs
   * because the API answers an audit only after triggering it (up to 30s),
   * waiting up to 180s for the engine and fetching the report (up to 60s
   * more; website-auditor-api's config.js): at 120s this server gave up on
   * audits the API was about to deliver (mcp_events, Nov 2026: five TIMEOUTs
   * at ~120.3s, one of them an audit that finished at 148s). Never below requestTimeoutMs, so a request
   * timeout raised by hand still lengthens it.
   * A tool cuts it to what is left of TOOL_CALL_BUDGET_MS, never below
   * requestTimeoutMs (auditTimeoutWithin). compare_competitors gives it to the
   * member's own site and to each competitor it starts; it starts one only
   * with at least requestTimeoutMs plus AFTER_AUDIT_MS of the budget left. Unset in a hand-built config,
   * requestTimeoutMs applies.
   */
  auditTimeoutMs?: number;
  /**
   * TTL (ms) for the audit cache. A domain audited within this window is reused
   * instead of spending a fresh audit against the daily quota. Defaults to 24h
   * to mirror the upstream engine's own AI-visibility cache.
   */
  auditCacheTtlMs: number;
  /**
   * TTL (ms) for the per-key subscription-tier cache. The tier is resolved from
   * the live `GET /api/subscription` endpoint and cached for this window so a
   * tier lookup isn't a round-trip on every tool call, while still reflecting
   * upgrades/downgrades reasonably fast. Defaults to 60s.
   */
  subscriptionCacheTtlMs: number;
  /**
   * EXPLICIT local-dev/testing override for the resolved tier. This is NOT the
   * default path: tier is normally resolved from the live subscription endpoint
   * (see `subscriptionCacheTtlMs`). Set `WA_DEV_TIER=pro`/`free` only to exercise
   * a tier locally without a real subscription. Ignored when no API key is set.
   */
  devTier?: Tier;
  /**
   * Emit P0 success-metric telemetry (session_init + tool_call) to the API
   * portal's /api/mcp-events endpoint. On by default; set WA_METRICS_DISABLED=1
   * to opt out (emission is always fire-and-forget and never blocks a tool call
   * either way).
   */
  metricsEnabled: boolean;
  /**
   * OAuth 2.1 authorization server for the hosted transport, and this server's
   * own canonical resource identifier. BOTH are required before any OAuth
   * surface appears: RFC 9728 metadata must name a `resource` and at least one
   * `authorization_servers` entry, so a half-configured pair could only publish
   * a document that fails discovery. Unset (the default, and every stdio
   * install) means Mixed Auth is off and this server behaves exactly as it did
   * before OAuth existed — see oauthEnabled in auth/oauth.ts.
   */
  oauthIssuer?: string;
  oauthResourceUrl?: string;
  /**
   * The single scope protected tools ask for. Deliberately ONE scope, not a
   * read/write split: ChatGPT's Apps SDK and the MCP authorization spec
   * disagree about mid-session scope escalation, so a tool that discovers it
   * needs a second scope has no reliable way to ask. Requesting the whole
   * capability up front is the honest version of what the consent screen has
   * to say anyway — every Pro tool needs the subscriber's account.
   */
  oauthScope: string;
  /**
   * Every scope this resource's authorization requests use, for the RFC 9728
   * document. A SUPERSET of oauthScope: that one names the audit capability a
   * tool needs, while this also carries the identity scopes ChatGPT requests
   * alongside it. Separate values because a tool needs `audit`, never `openid`.
   */
  oauthScopes: string[];
  /**
   * RFC 7662 introspection endpoint, where an access token is exchanged for the
   * account's API key. Defaults to the API's own path because that is where the
   * authorization server lives for this product; overridable because the issuer
   * and the API need not stay the same host forever.
   */
  oauthIntrospectionUrl?: string;
  /**
   * How this server authenticates ITSELF to that endpoint. RFC 7662 §2.1
   * requires it: an unauthenticated introspection endpoint is a token oracle
   * anyone who can reach it may probe. Sent as a bearer on the introspection
   * call only — it is never a caller-facing credential.
   */
  oauthIntrospectionSecret?: string;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * The whole tool call must answer inside this. Claude's limit on one tool
 * call (claude.com/docs/connectors/building) is 240s. Over HTTP the clock runs
 * from when the request arrived (ToolDeps.receivedAt), so sign-in, the price
 * refresh and the gate are inside it; on stdio, from when the tool is
 * entered. The margin covers the trip back, and on stdio what runs before
 * the tool.
 */
export const TOOL_CALL_BUDGET_MS = 240_000 - 15_000;

/**
 * What an audit that runs to its cut timeout leaves of the budget for the
 * reads a reply makes after it: get_ai_visibility's trend read (what is left
 * less AFTER_TREND_MS, so 3s then; more after an audit that ended early), then
 * the dashboard link (two 1.5s reads), the weekly block (2s) and the next
 * step, side by side.
 */
export const AFTER_AUDIT_MS = 6_000;

/** WA_AUDIT_TIMEOUT_MS unset: the longest a tool call's budget lets an audit run. */
export const DEFAULT_AUDIT_TIMEOUT_MS = TOOL_CALL_BUDGET_MS - AFTER_AUDIT_MS;

/**
 * The timeout for one audit request that a tool sends with *deadline* (its
 * entry time plus TOOL_CALL_BUDGET_MS) ahead: the audit timeout, cut to what
 * is left before the deadline less AFTER_AUDIT_MS, but never below requestTimeoutMs, the timeout
 * audits had before they got their own. A slow gate shortens the wait for the
 * audit down to that floor; a gate slower than the budget less the floor
 * (about 99s) can still push the call past the client's limit, as it could
 * before.
 */
export function auditTimeoutWithin(
  cfg: Pick<WaConfig, "auditTimeoutMs" | "requestTimeoutMs">,
  deadline: number,
  now: number = Date.now(),
): number {
  return Math.max(cfg.requestTimeoutMs,
    Math.min(cfg.auditTimeoutMs ?? cfg.requestTimeoutMs, deadline - AFTER_AUDIT_MS - now));
}

function parseIntOr(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * A timeout setting as parseInt always read WA_REQUEST_TIMEOUT_MS ("60000ms"
 * is 60000), kept in range. A value that is not plain digits is said on
 * stderr, and one under a second ("120", "120s", "1e5") is *fallback*, said
 * too: read as written it would abort every call at once.
 */
function parseTimeoutOr(value: string | undefined, fallback: number, name: string): number {
  const raw = value?.trim();
  if (!raw) return fallback;
  const plain = /^\d+$/.test(raw);
  const n = plain ? Number(raw) : parseIntOr(raw, NaN);
  if (n >= 1000 && n <= 2_147_483_647) {
    if (!plain) console.error(`[website-auditor-mcp] ${name} is not plain digits; read as ${n} ms`);
    return n;
  }
  console.error(`[website-auditor-mcp] ${name} must be a whole number of milliseconds `
    + `from 1000 to 2147483647; using ${fallback}`);
  return fallback;
}

function parseTier(value: string | undefined): Tier | undefined {
  return value === "free" || value === "pro" || value === "none" ? value : undefined;
}

function parseUpsellStyle(value: string | undefined): UpsellStyle {
  return value?.trim().toLowerCase() === "info" ? "info" : "link";
}

// Same shape as parseUpsellStyle: anything but the one opt-in value is the
// default, so an unset, blank or misspelt variable leaves a server exactly as
// it was rather than half-switching it.
function parseAuthChallenge(value: string | undefined): AuthChallenge {
  return value?.trim().toLowerCase() === "http" ? "http" : "result";
}

function parseToolCopy(value: string | undefined): ToolCopy {
  return value?.trim().toLowerCase() === "neutral" ? "neutral" : "full";
}

function parseLinkChannel(value: string | undefined): LinkChannel {
  const v = value?.trim().toLowerCase();
  return v === "chatgpt" || v === "claude" ? v : "mcp";
}

/**
 * An unexpanded config placeholder is not a value — it is the ABSENCE of one.
 *
 * Clients and deploy templates that support variable substitution (`${X}` in
 * Cursor plugin mcp.json, `${env:…}`/`${input:…}` elsewhere, `${X}` in compose
 * and Cloud Run) pass the placeholder through VERBATIM when nothing was set.
 * Verified in Cursor 3.15.19: a first-run install spawns the server with the
 * literal `WA_API_KEY=${WA_API_KEY}`.
 *
 * The key case is where this was found and is still the sharpest: read as a
 * key, that string is merely malformed, so the user who configured nothing was
 * told their key was invalid — accusatory, and it buried the "create one at …"
 * onboarding behind an error. But the predicate now decides five inputs, one of
 * which (WA_APPS_CHALLENGE_TOKEN) is not a credential at all, so the rule is
 * stated for values generally. See normalizeEnvValue, which is the entry point;
 * nothing should call this directly.
 */
function isUnexpandedPlaceholder(value: string): boolean {
  // Whole-string placeholder syntax only — ${X}, {X}, {{X}}, ${env:X} — plus
  // bare $X. A real key that merely CONTAINS a brace is left alone.
  return /^\$?\{{1,2}[^{}]*\}{1,2}$/.test(value) || /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

/**
 * The one place a raw configured string becomes a value, or nothing.
 *
 * Named for values rather than keys on purpose: the rule is about how a value
 * ARRIVED, not what it means. Every setting a client or deploy template
 * interpolates can reach us unexpanded, and each one that skipped this grew
 * its own bug — WA_API_KEY over HTTP (an accusatory "Invalid API key format"
 * where stdio gave onboarding), WA_HTTP_DEFAULT_KEY (every anonymous caller on
 * the box acting as a tenant named `${...}`), WA_APPS_CHALLENGE_TOKEN (serving
 * the literal placeholder with a 200, so the verifier reports a token mismatch
 * instead of the 404 that names the real cause). Three instances of one defect
 * is the argument for a single named rule rather than a habit.
 *
 * Deliberately NOT a `wa_` prefix check, for the key case. A value that is
 * present and merely wrong is a different answer from no value at all — the
 * whole four-way 401 split exists to keep those apart — so normalizing a typo
 * to "unset" would tell someone who pasted `wa-123` that they had configured
 * nothing, and strand them one step earlier than the truth. A placeholder is
 * the one string that genuinely IS the absence of a value rather than a bad
 * one.
 */
export function normalizeEnvValue(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return isUnexpandedPlaceholder(trimmed) ? undefined : trimmed;
}

/**
 * Whether this surface is a directory-listed host (the hosted ChatGPT server,
 * `upsellStyle: "info"`, or the hosted Claude connector, `toolCopy: "neutral"`).
 * It governs the up-front copy both directories review (tool descriptions,
 * instructions, next_step): no price, no trial and no call to upgrade there. What
 * an ANSWER may state is decided elsewhere: a plan boundary by upsellStyle
 * (upgradeOffer.ts mayPromote: the Claude connector states the trial, ChatGPT never
 * does), a free account's monthly cap by capStatesOffer (api/client.ts still uses this for the cap's raw
 * WaApiError message, which every reply replaces). Every other surface
 * (npm/stdio, a self-hosted server, and the agents service once it has Antigravity's
 * free audits: statesTermsUpFront) may state the offer up front too.
 */
export function isDirectoryChannel(config: Pick<WaConfig, "upsellStyle" | "toolCopy" | "freeAuditsChannel">): boolean {
  if (statesTermsUpFront(config.freeAuditsChannel)) return false;
  return config.upsellStyle === "info" || config.toolCopy === "neutral";
}

/**
 * Whether a free account's monthly cap (3 audits a UTC month) may state the Pro offer and link the trial
 * paywall. Every surface that is not directory-listed may, and so may the hosted Claude connector: its
 * paywall answers already state the trial (upgradeOffer.ts mayPromote), and its descriptions and
 * instructions stay neutral, which is what Anthropic's directory review reads (owner, 2026-12-21). The
 * Claude connector is told by its shape (link style, neutral copy, the claude link channel), not by this
 * server's free-audit flag, because the API decides on its own whether to send a cap. The hosted ChatGPT
 * server (`upsellStyle: "info"`) keeps the cap informational: OpenAI's guidelines 5.1.
 */
export function capStatesOffer(config: Pick<WaConfig, "upsellStyle" | "toolCopy" | "freeAuditsChannel" | "linkChannel">): boolean {
  return !isDirectoryChannel(config)
    || (config.upsellStyle === "link" && config.toolCopy === "neutral" && config.linkChannel === "claude");
}

/**
 * Whether a neutral-copy service still states the trial and the price up front (in its instructions and
 * tool descriptions) and in a spent allowance. Only Antigravity's (the Claude connector states them in a
 * spent monthly allowance too, but not up front: capStatesOffer): its published plugin rules, read
 * 2026-12-15, have nothing against it, where OpenAI's and Anthropic's reviews do, and without it the
 * plugin read as if there were no trial (owner, 2026-12-15). The rest of neutral copy stays: it
 * describes the tools and does not direct the model.
 */
export function statesTermsUpFront(channel: FreeAuditsChannel | boolean | undefined): boolean {
  return channel === "antigravity";
}

/**
 * A port from configuration, or a loud failure naming the bad value.
 *
 * Three failure modes, all of which reached production shapes:
 *   * BLANK is not a value. `??` only falls through on null/undefined, so an
 *     empty WA_HTTP_PORT counted as present: parseInt("") is NaN and
 *     listen(NaN) throws ERR_SOCKET_BAD_PORT on boot. .env.example ships the
 *     line as `WA_HTTP_PORT=`, so any compose env_file exported exactly that —
 *     and it also swallowed the PORT Cloud Run injects.
 *   * OUT OF RANGE still crashes. 70000 and -1 parse fine and are finite, and
 *     listen() rejects both the same way, so a plain int parse fixes the blank
 *     case while leaving the crash it was written to prevent.
 *   * SILENTLY WRONG is worse than either. A generic int fallback turns
 *     "havoc" into 8787 and "8080abc" into 8080, so a box behind a proxy comes
 *     up on a port nobody asked for and 502s with nothing in the log; `0.5`
 *     truncates to 0, which binds a random ephemeral port that no health probe
 *     will find.
 *
 * So: absent or blank takes the fallback, anything else must be a real port or
 * the process refuses to start with the offending value quoted. main() already
 * turns a throw into a one-line fatal and exit(1).
 *
 * `name` is the variable the value came from, because the message is read by
 * someone staring at a config file: "Invalid port" quoting a value they can see
 * in two places does not say which one to edit.
 *
 * Digits only, deliberately. Number() accepts 0x1F90 (8080), 0b1111 (15) and
 * 1e4 (10000) — all integers, all in range, none of them what the operator
 * wrote. Silently reinterpreting a port is the exact class the third bullet
 * above says this function exists to stop, and 0b1111 would try a privileged
 * bind.
 */
export function parsePort(raw: string | undefined, fallback: number, name = "port"): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const n = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  if (!Number.isInteger(n) || n <= 0 || n > 65535) {
    throw new Error(`Invalid ${name} ${JSON.stringify(trimmed)} — expected an integer from 1 to 65535.`);
  }
  return n;
}

// Every env value that can arrive interpolated goes through normalizeEnvValue,
// which is what its docstring already claimed and what only WA_API_KEY actually
// did. The URLs were the live hole: an unexpanded WA_UPGRADE_URL is truthy, so
// it beat the working default and every AUTH_REQUIRED / PRO_REQUIRED /
// INVALID_KEY payload shipped `create a key at ${WA_UPGRADE_URL}` as both prose
// and the structured `upgrade_url` — a dead signup link in exactly the messages
// this whole line of work exists to make followable. tagSource swallows the
// parse failure (`catch { return rawUrl }`), so nothing surfaced it.
export function loadConfig(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): WaConfig {
  const requestTimeoutMs = parseTimeoutOr(env.WA_REQUEST_TIMEOUT_MS, 120000, "WA_REQUEST_TIMEOUT_MS");
  // Never below the request timeout, which every tool holds an audit to anyway.
  const auditTimeoutSet = parseTimeoutOr(env.WA_AUDIT_TIMEOUT_MS,
    Math.max(DEFAULT_AUDIT_TIMEOUT_MS, requestTimeoutMs),
    "WA_AUDIT_TIMEOUT_MS");
  if (auditTimeoutSet < requestTimeoutMs) {
    console.error(`[website-auditor-mcp] WA_AUDIT_TIMEOUT_MS is below WA_REQUEST_TIMEOUT_MS; `
      + `using ${requestTimeoutMs}`);
  }
  // compare_competitors starts a competitor only this long after the request.
  const startWindowMs = TOOL_CALL_BUDGET_MS - AFTER_AUDIT_MS - requestTimeoutMs;
  if (startWindowMs < 10_000) {
    console.error(`[website-auditor-mcp] WA_REQUEST_TIMEOUT_MS leaves compare_competitors `
      + `${Math.max(0, startWindowMs)} ms to start a competitor, so it starts few or none `
      + `(the rest are skipped as time_limit)`);
  }
  if (requestTimeoutMs > TOOL_CALL_BUDGET_MS - AFTER_AUDIT_MS) {
    console.error(`[website-auditor-mcp] WA_REQUEST_TIMEOUT_MS is over what a tool call's `
      + `${TOOL_CALL_BUDGET_MS} ms budget leaves an audit: audits wait at least that long, `
      + `so a slow one can outlast the host's limit on a tool call`);
  } else if (auditTimeoutSet > TOOL_CALL_BUDGET_MS - AFTER_AUDIT_MS) {
    console.error(`[website-auditor-mcp] an audit timeout over ${TOOL_CALL_BUDGET_MS - AFTER_AUDIT_MS} ms `
      + `is cut to what is left of a tool call's ${TOOL_CALL_BUDGET_MS} ms budget, less `
      + `${AFTER_AUDIT_MS} ms for the reads after it, down to WA_REQUEST_TIMEOUT_MS`);
  }
  const apiKey = normalizeEnvValue(env.WA_API_KEY);
  const siteUrl = stripTrailingSlash(normalizeEnvValue(env.WA_SITE_URL) || "https://website-auditor.io");
  const upsellStyle = parseUpsellStyle(env.WA_UPSELL_STYLE);
  const linkChannel = parseLinkChannel(normalizeEnvValue(env.WA_LINK_CHANNEL));
  const toolCopy = parseToolCopy(normalizeEnvValue(env.WA_TOOL_COPY));
  const freeAuditsFor = normalizeEnvValue(env.WA_FREE_AUDITS)?.toLowerCase();
  // Each channel needs its whole service shape, so the copy-keyed behaviour
  // (descriptions, next_steps, instructions) always matches the channel: claude
  // only with neutral copy, which describes the free audit without telling
  // Claude to call a tool, chatgpt only without it, and antigravity with it on
  // the default link channel, so it cannot be turned on on the Claude service.
  const freeAuditsChannel: WaConfig["freeAuditsChannel"] =
    freeAuditsFor === "chatgpt" && upsellStyle === "info" && toolCopy !== "neutral" ? "chatgpt"
      : freeAuditsFor === "claude" && upsellStyle === "link" && linkChannel === "claude" && toolCopy === "neutral" ? "claude"
        : freeAuditsFor === "antigravity" && upsellStyle === "link" && linkChannel === "mcp" && toolCopy === "neutral" ? "antigravity"
          : undefined;
  return {
    apiBaseUrl: stripTrailingSlash(normalizeEnvValue(env.WA_API_BASE_URL) || "https://api.website-auditor.io"),
    siteUrl,
    apiKey,
    upgradeUrl: normalizeEnvValue(env.WA_UPGRADE_URL) || "https://api.website-auditor.io/admin_portal/",
    upsellStyle,
    upsellInfoUrl: stripTrailingSlash(normalizeEnvValue(env.WA_UPSELL_INFO_URL) || "") || siteUrl,
    authChallenge: parseAuthChallenge(normalizeEnvValue(env.WA_AUTH_CHALLENGE)),
    toolCopy,
    linkChannel,
    freeAudits: freeAuditsChannel !== undefined,
    freeAuditsChannel,
    requestTimeoutMs,
    // Never shorter than a request timeout raised by hand, which audits used to follow.
    auditTimeoutMs: Math.max(auditTimeoutSet, requestTimeoutMs),
    auditCacheTtlMs: parseIntOr(env.WA_AUDIT_CACHE_TTL_MS, 24 * 60 * 60 * 1000),
    subscriptionCacheTtlMs: parseIntOr(env.WA_SUBSCRIPTION_CACHE_TTL_MS, 60 * 1000),
    devTier: parseTier(env.WA_DEV_TIER?.trim()),
    metricsEnabled: !isTruthy(env.WA_METRICS_DISABLED),
    // Same normalizeEnvValue treatment as every other configured value. An
    // unexpanded issuer is the WA_APPS_CHALLENGE_TOKEN failure again: truthy,
    // so the metadata document publishes `${WA_OAUTH_ISSUER}` with a 200 and
    // the client's discovery fails against a URL nobody can debug, instead of
    // the 404 that says "no OAuth configured".
    oauthIssuer: normalizeEnvValue(env.WA_OAUTH_ISSUER),
    oauthResourceUrl: normalizeEnvValue(env.WA_OAUTH_RESOURCE_URL),
    oauthScope: normalizeEnvValue(env.WA_OAUTH_SCOPE) || "audit",
    // Defaults to the single scope, so an unset value behaves exactly as before.
    // The MCP must never advertise a scope the authorization server lacks — it
    // cannot see the AS's capabilities from here — so this is configured rather
    // than inferred.
    oauthScopes: (normalizeEnvValue(env.WA_OAUTH_SCOPES) || normalizeEnvValue(env.WA_OAUTH_SCOPE) || "audit")
      .split(/\s+/)
      .filter(Boolean),
    oauthIntrospectionUrl:
      normalizeEnvValue(env.WA_OAUTH_INTROSPECTION_URL) ||
      `${stripTrailingSlash(normalizeEnvValue(env.WA_API_BASE_URL) || "https://api.website-auditor.io")}/api/oauth/introspect`,
    oauthIntrospectionSecret: normalizeEnvValue(env.WA_OAUTH_INTROSPECTION_SECRET),
  };
}

/** Truthy-string check for boolean-ish env flags ("1", "true", "yes", "on"). */
function isTruthy(value: string | undefined): boolean {
  if (value === undefined) return false;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}
