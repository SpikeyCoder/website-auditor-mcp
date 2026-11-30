import { PRICE } from "../../src/tools/upgrade.js";
import { describe, it, expect, vi } from "vitest";
import { checkUpgradeStatus } from "../../src/tools/checkUpgradeStatus.js";
import { makeDeps } from "../helpers.js";
import { WaApiError } from "../../src/api/errors.js";
import { ALREADY_CONNECTED_NOTE } from "../../src/tools/context.js";

describe("check_upgrade_status [Free]", () => {
  it("no API key -> tier none with the portal URL and setup guidance (not an error)", async () => {
    const res = await checkUpgradeStatus({}, makeDeps({ config: { apiKey: undefined } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.tier).toBe("none");
    expect(res.data.upgrade_url).toContain("admin_portal");
    expect(res.data.message).toContain("WA_API_KEY");
  });

  it("active Pro -> tier pro with renewal date, no upsell language", async () => {
    const client = {
      getSubscription: vi.fn(async () => ({
        tier: "pro" as const,
        status: "active",
        current_period_end: "2026-08-26T00:00:00Z",
      })),
    };
    const res = await checkUpgradeStatus({}, makeDeps({ client }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.tier).toBe("pro");
    expect(res.data.current_period_end).toBe("2026-08-26T00:00:00Z");
    expect(res.data.message).toContain("renews");
  });

  it("trialing -> message names the trial end and auto-conversion", async () => {
    const client = {
      getSubscription: vi.fn(async () => ({
        tier: "pro" as const,
        status: "trialing",
        current_period_end: "2026-08-02T00:00:00Z",
      })),
    };
    const res = await checkUpgradeStatus({}, makeDeps({ client }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.status).toBe("trialing");
    expect(res.data.message).toContain("2026-08-02");
    expect(res.data.message).toContain("unless canceled");
  });

  it("pro set to cancel -> canceling flag + resubscribe pointer", async () => {
    const client = {
      getSubscription: vi.fn(async () => ({
        tier: "pro" as const,
        status: "active",
        current_period_end: "2026-08-26T00:00:00Z",
        cancel_at_period_end: true,
      })),
    };
    const res = await checkUpgradeStatus({}, makeDeps({ client }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.cancel_at_period_end).toBe(true);
    expect(res.data.message).toContain("set to end");
  });

  it("never subscribed -> upsell offers the trial WITH its prerequisites", async () => {
    const res = await checkUpgradeStatus({}, makeDeps({}));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.tier).toBe("free");
    expect(res.data.status).toBe("none");
    // There is a free allowance on a ChatGPT or Claude connection, so "no free tier" was false there; the
    // message says what is locked, and the allowance and the trial from the account's own facts
    // (tests/tools/checkUpgradeStatusOffer.test.ts).
    expect(res.data.message).not.toContain("no free API tier");
    expect(res.data.message).toContain("No active subscription");
    expect(res.data.message).toContain("get_recommendations");
    expect(res.data.message).not.toMatch(/all Website Auditor tools are locked/);
    // The trial returned 2026-08-04. Disclosure rule: the offer never travels
    // without the price, the payment-method requirement and the Terms — the
    // card sentence is what keeps "free trial" distinct from a free tier.
    expect(res.data.message).toContain("7-day free trial");
    expect(res.data.message).toContain(PRICE);
    expect(res.data.message).toContain("payment method");
    expect(res.data.message).toContain("Terms");
    // "eligible" — the endpoint cannot see trial_used_at, so the message may
    // not PROMISE a trial to someone the 12-month window would refuse.
    expect(res.data.message.toLowerCase()).toContain("eligible");
  });

  it("lapsed subscription -> real status surfaced, resubscribe pointer", async () => {
    const client = {
      getSubscription: vi.fn(async () => ({ tier: "free" as const, status: "canceled" })),
    };
    const res = await checkUpgradeStatus({}, makeDeps({ client }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.status).toBe("canceled");
    expect(res.data.message).toContain("lapsed");
    // Card 227: one tool still answers a key without Pro — never "all locked".
    expect(res.data.message).toContain("get_recommendations");
    expect(res.data.message).not.toMatch(/all Website Auditor tools are locked/);
  });

  it("invalid key -> INVALID_KEY error with upgrade_url", async () => {
    const client = {
      getSubscription: vi.fn(async () => {
        throw new WaApiError("INVALID_KEY", "Invalid API key.");
      }),
    };
    const res = await checkUpgradeStatus({}, makeDeps({ client }));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("INVALID_KEY");
    expect(res.error.upgrade_url).toBeTruthy();
  });

  it("consumes no audit quota and runs no audit", async () => {
    const runAudit = vi.fn();
    const res = await checkUpgradeStatus({}, makeDeps({ client: { runAudit } }));
    expect(res.ok).toBe(true);
    expect(runAudit).not.toHaveBeenCalled();
  });

  it("trial canceled mid-trial -> no auto-conversion promise; resubscribe pointer instead", async () => {
    const client = {
      getSubscription: vi.fn(async () => ({
        tier: "pro" as const,
        status: "trialing",
        current_period_end: "2026-08-02T00:00:00Z",
        cancel_at_period_end: true,
      })),
    };
    const res = await checkUpgradeStatus({}, makeDeps({ client }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.cancel_at_period_end).toBe(true);
    expect(res.data.message).toContain("not to convert");
    expect(res.data.message).toContain("Resubscribe");
    expect(res.data.message).not.toContain("starts automatically");
  });

  it("active Pro message carries no upsell or trial language", async () => {
    const client = {
      getSubscription: vi.fn(async () => ({
        tier: "pro" as const,
        status: "active",
        current_period_end: "2026-08-26T00:00:00Z",
      })),
    };
    const res = await checkUpgradeStatus({}, makeDeps({ client }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.message).not.toContain("Subscribe at");
    expect(res.data.message).not.toContain("trial");
  });

  it("lapsed-subscriber message states the 12-month rule, not a blanket trial promise", async () => {
    // A lapsed subscriber most likely used their trial recently; promising a
    // fresh one would be false for anyone inside the 12-month window. The
    // message states the rule and that billing otherwise starts immediately.
    const client = {
      getSubscription: vi.fn(async () => ({ tier: "free" as const, status: "canceled" })),
    };
    const res = await checkUpgradeStatus({}, makeDeps({ client }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.message).toContain("12 months");
    expect(res.data.message).toContain("billing starts immediately");
    expect(res.data.message).toContain("payment method");
  });
});

describe("check_upgrade_status: a malformed key is told where the key goes", () => {
  // Every other key failure ends by saying where the key goes — gateProTool's
  // invalid branch appends it, so does the no-key branch here. This one ended
  // at "Invalid API key format. Keys start with wa_." and stopped, leaving the
  // tool its own header calls "the one tool a caller with a broken key is MEANT
  // to reach" as the only surface naming the problem and not the remedy.
  const deps = (transport?: "stdio" | "http") => ({
    ...makeDeps({ config: { apiKey: "sk-proj-not-ours" } }),
    transport,
  });

  it("names the env var and the restart on stdio", async () => {
    const res = await checkUpgradeStatus({}, deps("stdio"));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("MALFORMED_KEY");
    expect(res.error.message).toContain("Keys start with wa_.");
    expect(res.error.message).toContain("WA_API_KEY");
    expect(res.error.message).toMatch(/restart/i);
  });

  it("names both headers on the hosted transport, never the env var", async () => {
    const res = await checkUpgradeStatus({}, deps("http"));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.message).toContain("Keys start with wa_.");
    expect(res.error.message).toMatch(/Authorization: Bearer/);
    expect(res.error.message).toMatch(/X-API-Key/);
    expect(res.error.message).not.toContain("WA_API_KEY");
  });
});

describe("check_upgrade_status — a token that did not resolve", () => {
  const OAUTH = {
    oauthIssuer: "https://api.website-auditor.io",
    oauthResourceUrl: "https://mcp.website-auditor.io/mcp",
    oauthScope: "audit",
  };

  it("says the connection could not be verified, without the price, like every gated tool", async () => {
    const deps = { ...makeDeps({ config: { apiKey: undefined, ...OAUTH } }), transport: "http" as const,
      authVia: "unresolved_token" as const };
    const res = await checkUpgradeStatus({}, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.message).toContain("could not verify");
    expect(res.data.message).not.toMatch(/\$\d/);
  });

  it("tells a caller who sent nothing that the request carried no connection", async () => {
    const deps = { ...makeDeps({ config: { apiKey: undefined, ...OAUTH } }), transport: "http" as const };
    const res = await checkUpgradeStatus({}, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.message).toContain("arrived without a Website Auditor connection");
    // Never that the ACCOUNT has none: false for a member whose old chat
    // sends no credential.
    expect(res.data.message).not.toMatch(/no Website Auditor account is connected|has none/i);
    // The way out for a chat begun before connecting (support, 2026-11-02),
    // last, so a first-time visitor reads "connect" first, and because the
    // instructions relay the note from its opening on.
    expect(res.data.message.endsWith(ALREADY_CONNECTED_NOTE)).toBe(true);
    // The URL clause ends before the note, with the stop spaced off the URL.
    expect(res.data.message).toMatch(/ \. Already connected/);
  });

  it("ends with the already-connected note under info style too", async () => {
    const deps = {
      ...makeDeps({ config: { apiKey: undefined, ...OAUTH, upsellStyle: "info" as const } }),
      transport: "http" as const,
    };
    const res = await checkUpgradeStatus({}, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.message).not.toMatch(/no Website Auditor account is connected|has none/i);
    expect(res.data.message.endsWith(ALREADY_CONNECTED_NOTE)).toBe(true);
    // The URL clause ends before the note, with the stop spaced off the URL.
    expect(res.data.message).toMatch(/ \. Already connected/);
  });
});
