import { describe, it, expect } from "vitest";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SERVED_TOOLS, labelFor } from "../src/tools/registry.js";
import { PLACES_RULES, PLACES_README_RULES } from "./fixtures/placesRules.js";
import { getAiVisibilityOutput } from "../src/tools/outputSchemas.js";
import { PROMPT_SPECS } from "../src/mcp/prompts.js";
import { annotationsFor, SERVER_VERSION } from "../src/mcp/server.js";
import { FALLBACK_PRICE } from "../src/tools/upgrade.js";

/**
 * Drift guards over the three files that describe this server to the outside
 * world but are never exercised by running it:
 *
 *   package.json  — npm
 *   server.json   — the MCP registry listing
 *   manifest.json — the .mcpb installer and directory listing
 *
 * They drift silently because nothing imports them. Both failure modes have
 * already happened in production: SERVER_VERSION sat at 1.0.6 while the
 * manifests said 1.0.7, so clients were told the wrong version at `initialize`;
 * and after get_sample_audit shipped, both listings still advertised
 * "All tools require an active subscription" with the API key marked required —
 * the exact message 1.0.8 existed to remove, left standing on the two surfaces a
 * prospective user actually browses.
 */
const root = join(__dirname, "..");
const read = (f: string) => JSON.parse(readFileSync(join(root, f), "utf8"));

const pkg = read("package.json");
const lock = read("package-lock.json");
const server = read("server.json");
const manifest = read("manifest.json");

describe("published manifests stay in sync with the code", () => {
  it("every listing states the fallback price, and no other", () => {
    // The listings publish with a release, and say what a new signup pays;
    // a running server states the API's price instead (tools/upgrade.ts).
    for (const [name, text] of [
      ["manifest.json", JSON.stringify(manifest)],
      ["server.json", JSON.stringify(server)],
      ["README.md", readFileSync(join(root, "README.md"), "utf8")],
    ] as const) {
      const prices = [...text.matchAll(/\$\d+(?:\.\d+)?\/(?:month|mo)\b/g)].map((m) => m[0]);
      expect(prices.length, name).toBeGreaterThan(0);
      expect(new Set(prices), name).toEqual(new Set([FALLBACK_PRICE]));
    }
  });

  it("every version string agrees", () => {
    expect(server.version).toBe(pkg.version);
    expect(manifest.version).toBe(pkg.version);
    expect(SERVER_VERSION).toBe(pkg.version);
    expect(server.packages[0].version).toBe(pkg.version);
    // The lockfile carries it twice and npm only rewrites it on install, so a
    // hand-edited version bump leaves it behind — it sat at 1.0.7 through the
    // 1.0.8 release and was only caught by an unrelated prune/install cycle.
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[""].version).toBe(pkg.version);
  });

  it("manifest.json lists exactly the tools the server actually serves", () => {
    const served = SERVED_TOOLS.map((t) => t.name).sort();
    const listed = manifest.tools.map((t: { name: string }) => t.name).sort();
    expect(listed).toEqual(served);
  });

  // Prompts are the one discovery surface where a HUMAN clicks instead of a
  // model inferring, which is why #37 added them — but registering them on the
  // server only reaches people who already connected. The bundle manifest is
  // what the directory renders, so an undeclared prompt is invisible exactly
  // where it was supposed to do its work. Same failure shape as the tools guard
  // above, on the surface that matters more.
  it("manifest.json lists exactly the prompts the server actually serves", () => {
    const served = PROMPT_SPECS.map((p) => p.name).sort();
    const listed = (manifest.prompts ?? []).map((p: { name: string }) => p.name).sort();
    expect(listed).toEqual(served);
  });

  it("carries each prompt's description and the text a host would insert", () => {
    for (const spec of PROMPT_SPECS) {
      const listed = (manifest.prompts ?? []).find((p: { name: string }) => p.name === spec.name);
      expect(listed, spec.name).toBeDefined();
      expect(listed.description, spec.name).toBe(spec.description);
      expect((listed.text ?? "").length, spec.name).toBeGreaterThan(0);
    }
  });

  it("declares each prompt's arguments, and none for the keyless one", () => {
    const byName: Record<string, { arguments?: string[] }> = Object.fromEntries(
      (manifest.prompts ?? []).map((p: { name: string }) => [p.name, p]),
    );
    for (const spec of PROMPT_SPECS) {
      const declared = [...(byName[spec.name]?.arguments ?? [])].sort();
      expect(declared, spec.name).toEqual(Object.keys(spec.argsSchema ?? {}).sort());
    }
    // The entry point that works for every install must stay one click.
    expect(byName["see_sample_report"]?.arguments ?? []).toHaveLength(0);
  });

  it("keeps the keyless fallback in every keyed prompt's listed text", () => {
    // The listing is what a directory visitor reads before installing. A prompt
    // that promises a check and then silently needs a subscription turns the
    // storefront into a paywall — the thing 1.0.8 onwards has been undoing.
    for (const p of (manifest.prompts ?? []) as Array<{ name: string; text: string }>) {
      if (p.name === "see_sample_report") continue;
      expect(p.text, p.name).toContain("get_sample_audit");
    }
  });

  it("server.json's free/pro split matches the registry's tiers", () => {
    const meta = server._meta["io.website-auditor/tools"];
    const byTier = (tier: string) =>
      SERVED_TOOLS.filter((t) => t.tier === tier).map((t) => t.name).sort();
    expect([...meta.free].sort()).toEqual(byTier("free"));
    expect([...meta.pro].sort()).toEqual(byTier("pro"));
  });

  it("neither listing marks the API key as required", () => {
    // get_sample_audit runs without one, and the .mcpb installer blocking on a
    // key is precisely the barrier this release set out to remove.
    const env = server.packages[0].environmentVariables.find(
      (e: { name: string }) => e.name === "WA_API_KEY",
    );
    expect(env.isRequired).toBe(false);
    expect(manifest.user_config.wa_api_key.required).toBe(false);
  });

  it("neither listing still claims every tool needs a subscription", () => {
    const env = server.packages[0].environmentVariables.find(
      (e: { name: string }) => e.name === "WA_API_KEY",
    );
    for (const text of [env.description, manifest.user_config.wa_api_key.description]) {
      expect(text.toLowerCase()).not.toContain("all tools require");
      // and should point somewhere actionable instead
      expect(text).toContain("admin_portal");
    }
  });

  // ── Storefront copy ───────────────────────────────────────────────
  //
  // The test above checked the env-var descriptions and missed the storefront
  // text entirely: manifest.long_description went on saying "Every tool
  // requires an active Website Auditor subscription" through 1.0.8, 1.0.9 and
  // 1.0.10 — false since get_sample_audit shipped, and shown on the Claude
  // Desktop listing page to exactly the keyless visitors that tool exists to
  // convert. It slipped both because it is a different field AND because the
  // phrasing was "Every tool requires", not the "all tools require" that was
  // being grepped for. Hence: every user-facing blurb, any phrasing.

  const BLURBS = () => [
    ["manifest.description", manifest.description],
    ["manifest.long_description", manifest.long_description],
    ["server.description", server.description],
  ];

  it("no storefront blurb claims a subscription is needed for everything", () => {
    for (const [where, text] of BLURBS()) {
      expect(text, where).not.toMatch(/every tool requires/i);
      expect(text, where).not.toMatch(/all tools require/i);
      expect(text, where).not.toMatch(/requires? (an )?active .{0,30}subscription\b(?!.{0,80}sample)/i);
    }
  });

  it("the long description tells a keyless visitor what they CAN do", () => {
    // The listing is read before install, by someone deciding whether to
    // bother. If the only thing it says about access is "pay first", the free
    // path may as well not exist.
    expect(manifest.long_description).toContain("get_sample_audit");
    expect(manifest.long_description.toLowerCase()).toMatch(/no api key|without an api key|no key/);
  });

  // ── Claude Desktop directory submission requirements ──────────────
  //
  // The directory is a fourth channel with its own form and a human review
  // queue. get_sample_audit makes this a LOCAL connector,
  // which is held to a stricter bar, and the docs are blunt about the cost of
  // getting it wrong: "Missing or incomplete privacy policies result in
  // immediate rejection." Audited by hand on 2026-08-04 and all passing;
  // pinned here so the next submission is not a coin flip.

  it("declares privacy policies, over HTTPS", () => {
    expect(Array.isArray(manifest.privacy_policies)).toBe(true);
    expect(manifest.privacy_policies.length).toBeGreaterThan(0);
    for (const url of manifest.privacy_policies) {
      expect(url, "privacy policy URLs must be HTTPS").toMatch(/^https:\/\//);
    }
  });

  it("manifest_version is new enough to carry privacy_policies", () => {
    // The field is only honoured from 0.2 onward; on an older manifest it
    // would be silently ignored and the submission rejected for its absence.
    const [major, minor] = String(manifest.manifest_version).split(".").map(Number);
    expect(major > 0 || minor >= 2).toBe(true);
  });

  it("README carries a Privacy Policy section", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    expect(readme).toMatch(/^#+\s*Privacy Policy\s*$/m);
  });

  // The submission FORM states requirements the docs do not, and this suite
  // only ever pinned the documented ones — so the author field pointed at the
  // product site through the 1.0.16 submission while the form asked for a
  // GitHub profile. Cheap to satisfy, invisible when wrong, and nobody tells
  // you: exactly the shape of thing that belongs in a test.
  it("the author field points at a GitHub profile, as the submission form requires", () => {
    expect(manifest.author?.url).toMatch(/^https:\/\/github\.com\/[^/]+\/?$/);
  });

  it("every served tool carries a title", () => {
    // Directory requirement: "All tools must include a title and the
    // applicable readOnlyHint or destructiveHint." The hints come from each
    // tool's effect (EFFECTS in src/tools/registry.ts); the titles live on the
    // specs here.
    const untitled = SERVED_TOOLS.filter((t: { name: string; title?: string }) =>
      !t.title || !String(t.title).trim());
    expect(untitled.map((t: { name: string }) => t.name)).toEqual([]);
  });

  it("each listed tool's label says what the tool does, as its annotations do", () => {
    // The directory shows these labels from manifest.json; ChatGPT and Codex
    // act on the served annotations. Both come from ToolSpec.effect through
    // the one EFFECTS table in src/tools/registry.ts, and
    // they disagreed until the portal flagged three audit tools listed as
    // read-only (2026-10-05 UTC). Every label is checked, in both directions:
    // a state-changing tool never says read-only in any spelling, and a
    // destructive one says so.
    for (const spec of SERVED_TOOLS) {
      const listed = manifest.tools.find((m: { name: string }) => m.name === spec.name);
      expect(listed, spec.name).toBeTruthy();
      // The bundled sample's listing opens with its pitch, not "title [label]".
      const titled = listed.description.startsWith(spec.title);
      if (spec.name !== "get_sample_audit") expect(titled, spec.name).toBe(true);
      const rest = titled ? listed.description.slice(spec.title.length) : listed.description;
      const label = rest.match(/^\s*(\[[^\]]*\])?/)![1] ?? "";
      // Anywhere in the listing, not just the label.
      if (!annotationsFor(spec).readOnlyHint) {
        expect(rest.replace(label, ""), spec.name).not.toMatch(/read[- ]?only|no side effects?/i);
      }
      expect(label, `${spec.name} (${spec.effect})`).toBe(labelFor(spec));
      // The EFFECTS table's own rows agree: a label says read-only (or nothing)
      // exactly when the served hint does, and destructive exactly when it is.
      const hints = annotationsFor(spec);
      expect(label === "[read-only]" || label === "", `${spec.name}: label vs readOnlyHint`).toBe(hints.readOnlyHint);
      expect(label.includes("destructive"), `${spec.name}: label vs destructiveHint`).toBe(hints.destructiveHint);
    }
  });

  it("the free tool named in the blurb is actually served and actually free", () => {
    // Guards against advertising a tool that was renamed or re-tiered.
    const spec = SERVED_TOOLS.find((t: { name: string }) => t.name === "get_sample_audit");
    expect(spec, "get_sample_audit is advertised but not served").toBeTruthy();
    expect(spec.tier).toBe("free");
  });

  // ── The unverified-name caveat reaches BOTH description surfaces ──
  //
  // #29 taught the runtime descriptions about `name_warning`, and the runtime
  // is what the model reads — but manifest.json is what the Desktop directory
  // renders, and it is also the copy a reviewer reads when deciding whether
  // the listing describes the product honestly. A tool that can return a score
  // measured against the wrong business should say so on every surface that
  // describes it, not only the one the model happens to load.
  //
  // Pinned as a LINKAGE, not as fixed wording: whichever tools the registry
  // caveats, the manifest must caveat too. Adding the caveat to a third tool
  // later cannot silently leave the listing behind.

  const CAVEATED = () =>
    SERVED_TOOLS.filter((t: { description: string }) => /name_warning/.test(t.description));

  it("some tool actually carries the caveat (the guard has something to guard)", () => {
    expect(CAVEATED().map((t: { name: string }) => t.name).sort()).toEqual([
      "get_ai_visibility",
      "run_audit",
    ]);
  });

  it("every caveated tool carries it in the manifest listing too", () => {
    for (const spec of CAVEATED()) {
      const listed = manifest.tools.find((t: { name: string }) => t.name === spec.name);
      expect(listed, `${spec.name} is served but not listed`).toBeTruthy();
      expect(listed.description, `${spec.name} manifest description`).toContain("name_warning");
      // The caveat is only useful if it says what to distrust and what to do:
      // naming the field alone reads as an API note, not a warning.
      expect(listed.description.toLowerCase(), `${spec.name} manifest description`).toMatch(
        /business name/,
      );
      expect(listed.description.toLowerCase(), `${spec.name} manifest description`).toMatch(
        /not (be )?verif|could not be verified|unverified/,
      );
    }
  });

  // ── The cited-sources semantics reach BOTH description surfaces ──
  //
  // Same linkage discipline as name_warning above, for the same reason it was
  // needed there: chaos_tester #447's `sources` was first documented only in
  // the runtime description, and manifest.json — the copy the directory
  // renders — drifted silently because nothing pinned it. Whichever tools the
  // registry teaches about `sources`, the manifest must mention it too.

  const SOURCED = () =>
    SERVED_TOOLS.filter((t: { description: string }) => /sources/.test(t.description));

  it("some tool actually documents sources (the guard has something to guard)", () => {
    expect(SOURCED().map((t: { name: string }) => t.name).sort()).toEqual([
      "get_ai_visibility",
      "get_gtm_plan",
      "run_audit",
    ]);
  });

  it("every sources-documenting tool mentions it in the manifest listing too", () => {
    for (const spec of SOURCED()) {
      const listed = manifest.tools.find((t: { name: string }) => t.name === spec.name);
      expect(listed, `${spec.name} is served but not listed`).toBeTruthy();
      expect(listed.description, `${spec.name} manifest description`).toContain("sources");
    }
  });

  // ── The per-area `places` semantics reach BOTH description surfaces ──
  //
  // Same linkage as name_warning and sources above: the directory listing must
  // not leave out the one rule a reader can get wrong (a null count is not
  // measured, never zero).
  it("every tool whose runtime description covers `places` carries the same rules in the manifest", () => {
    const withPlaces = SERVED_TOOLS.filter(
      (t: { name: string; description: string }) => t.name === "get_ai_visibility" || /`places`|places_not_shown/.test(t.description),
    );
    // Drift the other way: a manifest entry that mentions places must be a tool whose runtime description does too.
    const served = new Set(withPlaces.map((t: { name: string }) => t.name));
    for (const listed of manifest.tools as Array<{ name: string; description: string }>) {
      if (/places_not_shown|`places`|\bplaces:/.test(listed.description)) {
        expect(served.has(listed.name), `${listed.name}: manifest mentions places, runtime description does not`).toBe(true);
      }
    }
    for (const spec of withPlaces) {
      const listed = manifest.tools.find((t: { name: string }) => t.name === spec.name);
      expect(listed, `${spec.name} is served but not listed`).toBeTruthy();
      for (const [rule, pattern] of PLACES_RULES) {
        expect(listed.description, `${spec.name} manifest: ${rule}`).toMatch(pattern);
      }
    }
  });

  it("the README row and the output schema carry the places rules too", () => {
    const row = readFileSync(join(root, "README.md"), "utf8").split("\n").find((l) => l.startsWith("| `get_ai_visibility`"))!;
    for (const [rule, pattern] of PLACES_README_RULES) expect(row, `README: ${rule}`).toMatch(pattern);
    const shape = getAiVisibilityOutput as Record<string, { description?: string }>;
    expect(shape.places.description).toMatch(/separately from the citywide score \(not a breakdown of it\)/);
    expect(shape.places.description).toMatch(/absent means no area results, not a failure/);
    // The per-field rules live on the item's fields: read them off the schema's JSON form.
    const item = (z.object(getAiVisibilityOutput).shape.places as z.ZodOptional<z.ZodArray<z.ZodObject<z.ZodRawShape>>>)
      .unwrap().element.shape;
    const json = Object.values(item).map((f) => f.description ?? "").join("\n");
    expect(json).toMatch(/never a zero, and not evidence the business is absent there/);
    expect(json).toMatch(/null when the area was not measured \(not zero, and not evidence the business is absent there\)/);
    expect(json).toMatch(/0 when `state` says the area was not measured/);
    expect(json).toMatch(/null when the area was not measured or no figure was sent/);
  });

  it("the primary sources surface explains the semantics, not just the key", () => {
    // get_ai_visibility is where the evidence lives, so its listing must carry
    // the two things a reader can get wrong: competitor rows are not targets,
    // and null-vs-absent mean different things.
    const listed = manifest.tools.find((t: { name: string }) => t.name === "get_ai_visibility");
    expect(listed.description).toMatch(/competitor rows as context/i);
    expect(listed.description).toMatch(/null/);
    expect(listed.description).toMatch(/absent/);
  });

  it("lists get_changes by what it computes, as the registry describes it", () => {
    // The directory renders this copy, and it promised engines gained or lost,
    // competitor moves and new or resolved issues, none of which get_changes
    // computes. The registry's copy and computeChanges are pinned in
    // tests/tools/registry.test.ts.
    const listed = manifest.tools.find((t: { name: string }) => t.name === "get_changes");
    expect(listed.description).toContain("the change in the overall score and the per-engine score changes, for engines measured both times");
    expect(listed.description).toContain("Report what changed in a website's AI-visibility score, only between two snapshots that asked the same question");
    expect(listed.description).not.toMatch(/\bgained\b|\blost\b|competitors? (that )?moved|competitor (moves|changes)|(new|resolved) issues|overtake/i);
  });

  it("titles get_changes by what it reports, and opens its listing with that title", () => {
    // "What changed since last check" promised a comparison with the caller's last look, and get_changes reports the
    // latest like-for-like change. The directory shows the title, and the listing opens with it.
    const spec = SERVED_TOOLS.find((t: { name: string }) => t.name === "get_changes")!;
    const listed = manifest.tools.find((t: { name: string }) => t.name === "get_changes");
    expect(spec.title).toBe("What changed in AI visibility");
    expect(listed.description.startsWith(`${spec.title} [read-only]. `)).toBe(true);
  });

  // ── The tracked-domain claim reaches NO description surface ──
  //
  // registry.ts and README dropped "Requires the domain to be tracked" when the
  // API was shown to read snapshots keyed by user and domain alone (no
  // tracked-domains check, and every audit writes a snapshot), but the manifest
  // listing kept it — the exact drift this file exists to catch, missed because
  // the sweep stopped at the surfaces the code imports. An agent believing the
  // claim would either decline a change question an untracked domain can already
  // answer, or call track_site first and spend one of only five monitoring slots.
  // Pinned on the surface the directory renders, not only the registry's own.

  it("no get_changes listing still says the domain must be tracked", () => {
    const listed = manifest.tools.find((t: { name: string }) => t.name === "get_changes");
    expect(listed, "get_changes is served but not listed").toBeTruthy();
    expect(listed.description).not.toMatch(/requires? the domain to be tracked/i);
    expect(listed.description).toContain("need not be tracked");
  });

  it("track_site's listing joins the history rather than claiming to establish it", () => {
    // Same drift, other tool: the directory copy said track_site "establishes
    // the history that get_changes reads from", which next to a get_changes
    // that needs no tracking reads as a prerequisite. It is not one — the
    // weekly re-audits join a history audits already accrue.
    const listed = manifest.tools.find((t: { name: string }) => t.name === "track_site");
    expect(listed, "track_site is served but not listed").toBeTruthy();
    expect(listed.description).not.toMatch(/establish(es)? the history/i);
    expect(listed.description).toContain("a history every audit already accrues, tracked or not");
  });
});

describe("the published build", () => {
  it("carries no source comments: they stay in src/", () => {
    expect(read("tsconfig.json").compilerOptions.removeComments).toBe(true);
  });
});
