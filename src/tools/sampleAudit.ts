/**
 * get_sample_audit [Free — no API key required]
 *
 * The only tool a developer with no key can actually run, and the reason it
 * exists: `POST /api/keys` requires an active subscription, so there is no way
 * to obtain even a free key without paying first. Without this, the
 * product is bought entirely sight-unseen.
 *
 * Deliberately does no work. No `gateProTool`, no subscription lookup, no
 * network call, no quota — so it answers with no key, with a revoked key, and
 * while the API is down. The whole value is that it cannot fail at the moment
 * someone is deciding whether this is worth paying for.
 *
 * Takes no domain argument, and always reports example.com. Accepting a domain
 * would return canned numbers that read as a real audit of the caller's own
 * site — the one outcome worse than showing nothing.
 */
import { freeAllowance, freeAllowanceApplies, keySetupNote, ok, type ToolDeps, type ToolResult } from "./context.js";
import { upgradeLink, trialTerms, plansAreDescribedAt } from "./upgrade.js";
import { oauthEnabled } from "../auth/oauth.js";
import { sampleAuditReport } from "./sampleData.js";
import type { AuditReport } from "../api/types.js";

export interface SampleAudit {
  /** Always true. The caller must never mistake this for a live result. */
  is_sample: true;
  /** The fixed domain this sample describes. Never the caller's own. */
  domain: string;
  /** Plain-language framing for the model to relay. */
  note: string;
  /** The real `GET /api/audit` payload shape, populated with example.com data. */
  audit: AuditReport;
  /** What a real run costs, the trial first (trialTerms). Absent under info style, which states no price. */
  price?: string;
  /** Where to subscribe and mint a key. */
  upgrade_url: string;
}

const SAMPLE_DOMAIN = "example.com";

/**
 * What a real audit needs where there are no free audits: a plan or a subscription, on the connected account or with a
 * key. Under info style no price (plansAreDescribedAt).
 */
function requirementOf(deps: ToolDeps, mixedAuth: boolean): string {
  // A caller who pasted a key on a Mixed Auth server is a key user, not a login.
  const what = mixedAuth && deps.authVia !== "key" ? "on a connected account" : "and an API key";
  return deps.config.upsellStyle === "info"
    ? `plan ${what}. ${plansAreDescribedAt(deps.config)}.`
    : `subscription ${what} (${trialTerms()}).`;
}

export async function getSampleAudit(
  _args: Record<string, never>,
  deps: ToolDeps,
): Promise<ToolResult<SampleAudit>> {
  // Under Mixed Auth the login carries the key, so a real audit's requirement (requirementOf) is a plan on the
  // connected account — for a connected reader too, whose key came from the login.
  const mixedAuth = deps.transport === "http" && oauthEnabled(deps.config);
  // Where the account behind the login has free audits, say what it has and what a plan adds, not that a real
  // audit needs a plan. A pasted key never has them (freeAllowanceApplies), so it keeps the requirement. No tier is
  // looked up (this tool must not: see the header), so a member is told the same fact as anyone, as the sentence this
  // replaced told a member "you need a plan". The trial and the price stay where the note had the price, after Pro: this is a tool
  // result, which a link-style server (the Claude connector included) states it in, as the `price` field does; the
  // reviewed copy (descriptions, instructions) does not, and the info style states none. A token that did not
  // resolve (authVia "unresolved_token") is a connection that failed and is told to reconnect below: the allowance
  // is what the reconnected account has, so it is said to it too.
  const free = freeAllowanceApplies(deps);
  const note = free
    ? `To audit a real domain, use a connected Website Auditor account: ${freeAllowance(deps.config.upsellStyle, { proTerms: deps.config.upsellStyle === "info" ? undefined : trialTerms(), channel: deps.config.freeAuditsChannel })}.` +
      // (The space before the stop keeps the link a token of its own: it carries `?source=mcp`.)
      (deps.config.upsellStyle === "info" ? ` ${plansAreDescribedAt(deps.config)} .` : "")
    : `To audit a real domain you need a Website Auditor ${requirementOf(deps, mixedAuth)}`;
  return ok({
    is_sample: true,
    domain: SAMPLE_DOMAIN,
    note:
      `This is fixed sample data for ${SAMPLE_DOMAIN}, not a live audit, and not a result ` +
      `for any site you asked about. It shows the exact response shape a real run returns — ` +
      `scored summary, per-test results, and the AI-visibility breakdown by engine. ` +
      note +
      // Only for a caller who has no key. This tool does no gating and no key
      // check, so the note was appended unconditionally — which turned a
      // statement of what a real audit requires into a setup procedure served
      // to people who are already set up. A paying subscriber running the demo
      // was told to set a key and restart their client, which reads as "your
      // key isn't working", on the highest-traffic string in the package: the
      // keyless surface a marketplace reviewer sees first.
      //
      // Under Mixed Auth there is no key to deliver at all — the host's login
      // carries it — and the unverified and not-connected errors send readers
      // here, so the header instruction would contradict what they just read.
      (deps.config.apiKey
        ? ""
        : mixedAuth
          ? " Connect (or reconnect) your account when your app offers to — there is no key to paste."
          : ` ${keySetupNote(deps.transport)}`),
    audit: sampleAuditReport(),
    // Omitted under info style: a price field is a price display, which
    // OpenAI's rules forbid a plugin to show (tools/upgrade.ts).
    ...(deps.config.upsellStyle === "info" ? {} : { price: trialTerms() }),
    upgrade_url: upgradeLink(deps.config),
  });
}
