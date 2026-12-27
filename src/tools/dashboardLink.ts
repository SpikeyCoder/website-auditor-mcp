/**
 * The member's own dashboard, linked from the success replies of the tools
 * that are about a site.
 *
 * WHY. Trialists who used the product inside ChatGPT or Claude mostly never
 * opened the dashboard: a reply is JSON the model summarises, and nothing in it
 * pointed at the page where the AI crawler check, the competitors and the
 * visits from AI assistants live. The reply now carries `dashboard`
 * ({ url, note }) and the same sentence is folded into `summary`, the text the
 * model reads.
 *
 * THE RULES, each one a way this went wrong on paper before it was written:
 *   * Pro members only. A caller without Pro gets no `dashboard` key and no
 *     line about one: the link is the member's own page, and an "upgrade to
 *     see your dashboard" sentence would be promotion under the OpenAI and
 *     Anthropic directory rules. The paywall answers already say what they say.
 *   * `?site=` only for a site the member tracks. The dashboard ignores a site
 *     that is not one of the member's active tracked domains and opens their
 *     first one instead, so a link that names an untracked site would open a
 *     different site than the one just discussed. For an untracked site, or a
 *     member who tracks nothing, the link is the plain dashboard and the note
 *     says to track the site first. A reply about all of a member's sites
 *     links the plain dashboard too, which lists them.
 *   * No `refresh=1`. It makes the dashboard re-ask every model on arrival and
 *     spends the member's weekly claims; a link in a conversation must not.
 *   * One `src` label, `<channel>-<tool>`, from a closed set. It is read by
 *     the dashboard's counters, so a tool or channel that is not on the list
 *     reads as `other` / `mcp` rather than becoming a new value. It never
 *     carries the domain.
 *   * The link must never cost the reply. One read of GET /api/tracked-domains
 *     per call (or none when the tool already holds the list), a short
 *     timeout, and any failure means no link. Callers invoke this only after
 *     their own work succeeded, so a failing tool never gains a read.
 *   * Neutral words: what is on the dashboard, nothing about price, trials or
 *     plans.
 */
import { normalizeDomain } from "../api/domain.js";
import { isPro } from "../auth/entitlements.js";
import type { DashboardLink } from "../api/types.js";
import type { LinkChannel } from "../config.js";
import type { ToolDeps } from "./context.js";

export type { DashboardLink };

/** The tools that carry a link. Anything else is labelled "other". */
export const DASHBOARD_LINK_TOOLS = [
  "run_audit",
  "get_ai_visibility",
  "get_monitoring_status",
  "compare_competitors",
  "get_recommendations",
  "get_gtm_plan",
  "track_site",
] as const;
export type DashboardLinkTool = (typeof DASHBOARD_LINK_TOOLS)[number];

const CHANNELS: readonly LinkChannel[] = ["mcp", "chatgpt", "claude"];

/** How long the tracked-domains read may take before the link is skipped. */
export const TRACKED_READ_TIMEOUT_MS = 1500;

/**
 * The tier lookup's limit for a reply due by *deadline*: what is left of it
 * less the tracked-domains read that follows, at least TRACKED_READ_TIMEOUT_MS
 * and at most requestTimeoutMs. So a lookup that a lapsed cache sends to the
 * API keeps the link whenever there is time for it.
 */
export function tierTimeoutWithin(
  cfg: { requestTimeoutMs: number }, deadline: number, now: number = Date.now(),
): number {
  return Math.min(cfg.requestTimeoutMs,
    Math.max(TRACKED_READ_TIMEOUT_MS, deadline - TRACKED_READ_TIMEOUT_MS - now));
}

/** `<channel>-<tool>` from the closed sets; the domain is never part of it. */
export function linkLabel(channel: string | undefined, tool: string): string {
  const c = CHANNELS.find((x) => x === channel) ?? "mcp";
  const t = (DASHBOARD_LINK_TOOLS as readonly string[]).includes(tool) ? tool : "other";
  return `${c}-${t}`;
}

function host(input: string | undefined): string | undefined {
  if (!input) return undefined;
  try {
    return normalizeDomain(input);
  } catch {
    return undefined;
  }
}

const WHAT = "the AI crawler check, your competitors and visits from AI assistants";

/** Appends the link's note to a summary sentence; a missing link changes nothing. */
export function withDashboardNote(summary: string, link: DashboardLink | null): string {
  return link ? `${summary} ${link.note}` : summary;
}

/** The result's optional field: present only when there is a link. */
export function dashboardField(link: DashboardLink | null): { dashboard?: DashboardLink } {
  return link ? { dashboard: link } : {};
}

export interface DashboardLinkOptions {
  /**
   * The member's active tracked domains when the tool already holds them
   * (get_monitoring_status, track_site). When given, no read is made.
   */
  tracked?: readonly string[];
  /**
   * A limit on the tier lookup, for a reply that comes after a long audit:
   * its tier cache has often lapsed by then, and a slow lookup must cost the
   * link, not the reply. Unset, the lookup takes as long as it takes.
   */
  tierTimeoutMs?: number;
}

/**
 * Build the link for a successful reply, or null (not Pro, the read failed,
 * or the domain is unusable). `domain` is the site the reply is about; omit it
 * for a reply about all of the member's sites.
 */
export async function dashboardLink(
  deps: ToolDeps,
  tool: DashboardLinkTool,
  domain?: string,
  opts: DashboardLinkOptions = {},
): Promise<DashboardLink | null> {
  try {
    // Bounded when the caller says so (opts.tierTimeoutMs). The lookup goes
    // on and fills the cache either way.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lookup = deps.subscriptions.resolve(deps.config.apiKey);
    const resolved = opts.tierTimeoutMs === undefined ? await lookup : await Promise.race([
      lookup,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("subscription read timed out")), opts.tierTimeoutMs);
      }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
    if (!isPro(resolved.tier)) return null;

    const trackedHosts = await trackedHostsFor(deps, opts.tracked);
    if (!trackedHosts) return null;

    const base = `${deps.config.siteUrl}/dashboard`;
    const src = `src=${encodeURIComponent(linkLabel(deps.config.linkChannel, tool))}`;
    const asked = host(domain);
    // A domain that cannot be read as one is not a site to talk about.
    if (domain !== undefined && !asked) return null;

    if (asked && trackedHosts.includes(asked)) {
      const url = `${base}?site=${encodeURIComponent(asked)}&${src}`;
      return { url, note: `Your dashboard for ${asked} shows ${WHAT}: ${url}` };
    }

    const url = `${base}?${src}`;
    // A reply about all of the member's sites (no domain) links the dashboard
    // itself, which lists them; naming one site would assume which the page
    // opens on, and that is the dashboard's choice.
    if (domain === undefined && trackedHosts.length > 0) {
      return { url, note: `Your dashboard shows ${WHAT} for the sites you track: ${url}` };
    }
    // Said as a fact about the page, not as a tool to call: the model decides
    // whether tracking is wanted. No tool name, so a neutral-copy server's
    // replies never read as an instruction.
    const what = asked ? `Track ${asked} first` : "Track a site first";
    return { url, note: `${what} to see it on your dashboard, which shows ${WHAT}: ${url}` };
  } catch {
    return null;
  }
}

async function trackedHostsFor(
  deps: ToolDeps,
  known: readonly string[] | undefined,
): Promise<string[] | null> {
  let raw: readonly string[];
  if (known) {
    raw = known;
  } else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const list = await Promise.race([
        deps.client.listTrackedDomains(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("tracked-domains read timed out")), TRACKED_READ_TIMEOUT_MS);
        }),
      ]);
      raw = list.tracked.filter((t) => t.active !== false).map((t) => t.domain);
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return raw.map((d) => host(d)).filter((h): h is string => h !== undefined);
}
