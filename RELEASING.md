# Releasing

**Five channels ship this server, and they are separate publishes.** Feeding
only one is how 1.0.8, 1.0.9 and 1.0.10 reached npm while every Claude Desktop
user stayed on 1.0.6 — which meant `get_sample_audit`, the telemetry that would
have revealed it, and the storefront copy were all invisible to real users for
days. Nothing warns you; the versions just quietly disagree.

| Channel | Command | Who it reaches |
|---|---|---|
| npm | `npm publish` | `npx -y website-auditor-mcp` configs (self-updating) |
| MCP registry | `mcp-publisher publish` | the MCP registry / directory consumers |
| `.mcpb` bundle | see below | direct/manual installs, GitHub release |
| **Claude Desktop directory** (`.mcpb`) | **closed — the directory no longer accepts `.mcpb` submissions (see below)** | **Claude Desktop users who installed from the in-app directory, frozen at the last approved version** |
| **Claude connector** (remote; directory listing pending) | **tools: deploy the Claude box (`website-auditor-mcp-claude`); listing submission pending (claude.ai/directory/manage); once approved, listing text is a listing edit + review** | **Claude users on web, Desktop and mobile who added the connector** by hand as a custom connector (the listing is not yet approved) — see docs/CLAUDE-CONNECTOR.md |
| **ChatGPT/Codex plugin directory** | **tools: the portal's daily scan of the hosted server (deploy it); skills and listing text: the portal's release ZIP → `npm run pack:codex` → portal upload + review** | **ChatGPT and Codex users who added the listed plugin** |
| **Antigravity Marketplace** (submitted 2026-12-15, in review) | **tools: deploy `website-auditor-mcp-agents`; skills and listing text: a new `antigravity-plugin/plugin.json` version** | **Antigravity users who installed the plugin from this repository**; the Marketplace once Google lists it — see docs/ANTIGRAVITY-PLUGIN.md |

**Codex has no directory of its own for MCP servers — don't go looking for
one.** MCP servers have no Codex submission process (verified 2026-08-10): Codex users
install straight from npm via `codex mcp add` / `~/.codex/config.toml` — the
README has the config — so `npm publish` already reaches them, and their
`npx -y` installs self-update like everyone else's.

The adjacent surface that DOES take submissions is the **plugin catalog shared
by ChatGPT and Codex** (the in-product directory users browse, search and
`@`-invoke; plugins can bundle MCP servers). **Published**: 1.0.16 was live on
2026-10-04, so it is the fifth row above. Its tools follow the hosted server
by daily scan, so deploying that server is the release step for them; skills
and listing text need a new ZIP and a review (docs/CODEX-PLUGIN.md,
"Updating the published listing").

**Cursor is the same shape.** `npm publish` already reaches Cursor users
(`~/.cursor/mcp.json`; the README carries the config and a one-click install
link). The **Cursor Marketplace** is a reviewed plugin channel on top:
`cursor-plugin/` (pinned by `tests/cursorPlugin.test.ts`), **submitted for
review 2026-08-13** — docs/CURSOR-PLUGIN.md has the full submission record.
Do not assume it landed; the listing exists only when Cursor says so.

Two things make this channel unlike the Claude directory, and both cut in your
favour. The plugin bundles the server unpinned (`npx -y`), so npm releases
flow through **without re-review** — only changes to the plugin itself
(manifest, skills) re-enter the queue. But review reads the **repo at
`main`**, not an uploaded snapshot, so `cursor-plugin/` must stay
submission-ready on main rather than only at submission time.

## Just run the script

```
npm run release              # prompts before publishing
npm run release -- --dry-run # check the preconditions, publish nothing
```

`scripts/release.sh` does everything below in the right order, refuses to start
if a precondition fails, and — critically — checks BOTH channels afterwards
rather than assuming. The manual steps are kept for when something goes wrong.

## Steps

> **The hosted server is NOT in this list, and `npm run release` does not touch
> it.** `src/http.ts` runs on Cloud Run as `website-auditor-mcp`, mapped to
> mcp.website-auditor.io, and it is deployed by hand, from this repository's
> checkout:
>
> ```
> grep -q '"name": "website-auditor-mcp"' package.json && gcloud run deploy website-auditor-mcp --source . --region us-central1
> ```
>
> **`--source .` deploys whatever folder you are in, and `gcloud run deploy`
> keeps the service's env.** Run from another repository's folder (the sibling
> API's, say), it replaces this service with that repository's app: the deploy
> finishes normally and the tools answer 404. The `grep` passes only in a folder
> whose package.json names this package, and stops the command in any other
> (it deploys nothing, and prints nothing, or grep's error where there is no
> package.json). Then read the endpoint, not the deploy's own success:
> `curl https://mcp.website-auditor.io/health` answers `{"ok":true,"version":…}`
> when this server is what runs (the Claude service answers the same at
> `https://claude-mcp.website-auditor.io/health`). Anything
> else means the wrong code is live: send traffic back to the last good revision
> at once, and name it from the list:
>
> ```
> gcloud run revisions list --service website-auditor-mcp --region us-central1
> gcloud run services update-traffic website-auditor-mcp --region us-central1 --to-revisions <last good revision>=100
> ```
>
> A rollback pins the service to that revision, so a later deploy gets no
> traffic until you send it some. Do that with `update-traffic --to-latest` only once the newest revision is
> the right one: it sends everything to the newest revision, wrong or not. A
> wrong newest revision cannot be directly deleted; deploy a correct one from
> this folder first, then delete it. The Claude service is the same: the
> command with `website-auditor-mcp-claude` for the service name, guard
> included, and the same rollback with that name.
>
> There are THREE hosted services from the same source, and a hosted release
> deploys all of them: `website-auditor-mcp` (ChatGPT, `WA_UPSELL_STYLE=info`),
> `website-auditor-mcp-claude` (Claude, `WA_AUTH_CHALLENGE=http`,
> `WA_TOOL_COPY=neutral`) and `website-auditor-mcp-agents` (the Antigravity
> plugin: the Claude settings with its own free audits, `WA_FREE_AUDITS=antigravity`). Deploying one leaves the
> others' users on the old build. `gcloud run deploy` keeps a service's
> existing env, so the other commands are the same as the first with the
> service name changed. Setup and checks: docs/CLAUDE-CONNECTOR.md and
> docs/ANTIGRAVITY-PLUGIN.md.
>
> **After a hosted release, run `npm run check:hosted`** (add
> `-- --expect <version>` for the version you just released), then
> `npm run check:hosted -- --claude https://agents-mcp.website-auditor.io` for
> the third service. Each run compares two: the first https://mcp.website-auditor.io
> and https://claude-mcp.website-auditor.io, the second https://mcp.website-auditor.io
> and https://agents-mcp.website-auditor.io. It asks both the
> three read-only questions a client asks first (`/health`, `initialize`,
> `tools/list`; it calls no tool) and says whether they agree: same version,
> the same tool names, and each answering as this server. Exit 0 they agree, 1
> they disagree (one is behind), 2 a service does not answer as this server
> (unreachable, or another app's code is live), or the command line is wrong
> (the output says which). It cannot tell two builds of one
> version number apart, and the two services' instructions differ by design, so
> those are not compared.
>
> Measured 2026-09-07, after PR #76 merged to main: `curl
> https://mcp.website-auditor.io/health` returned `{"ok":true,"version":"1.0.22"}`
> and its `tools/list` carried no `engine_status` — i.e. the live build predated
> the fix while reporting a version string main had moved past. Publishing to
> npm leaves every HTTP, OAuth and Codex-plugin client on the old build.
>
> **`WA_LINK_CHANNEL` is set once per hosted service, not on every deploy.**
> The dashboard link in Pro replies is tagged `src=<channel>-<tool>`, and the
> channel comes from this variable (`mcp` when unset, so an unset service still
> works but its links read `mcp-*`). Because `gcloud run deploy` keeps a
> service's existing env, set it once with `update`, then deploy as usual:
>
> ```
> gcloud run services update website-auditor-mcp --region us-central1 --update-env-vars WA_LINK_CHANNEL=chatgpt
> ```
>
> `--update-env-vars` adds or changes only the named variable (`--set-env-vars`
> would replace the whole env). The Claude service, `website-auditor-mcp-claude`,
> is meant to carry `WA_LINK_CHANNEL=claude` in its env (docs/CLAUDE-CONNECTOR.md); to check, read
> the variable names:
>
> ```
> gcloud run services describe website-auditor-mcp-claude --region us-central1 --format='value(spec.template.spec.containers[0].env[].name)'
> ```
>
> A version number cannot tell a stale revision from a current one (see
> docs/SUBMISSION-TESTS.md). Check the endpoint, not the number.

1. Bump the version. SEVEN strings must agree — package.json, package-lock.json
   (x2), manifest.json, server.json (x2) and `src/version.ts`.
   `tests/manifests.test.ts` fails if any lags, after a bump once left the
   manifests behind at 1.0.7.

   ```
   npm version <x.y.z> --no-git-tag-version
   # then hand-edit manifest.json, server.json and src/version.ts
   npx vitest run tests/manifests.test.ts
   ```

2. Full suite + typecheck: `npm run typecheck && npx vitest run`

3. Build and pack the bundle. **Prune dev dependencies first** — a naive pack
   after a dev install produces a ~30MB / 2500-file bundle with vitest and
   typescript inside, versus 2.6MB / ~1926 files pruned. The pack step does not
   warn.

   ```
   npm run build
   npm ci --omit=dev
   # mcpb names its output after the directory unless given a path
   npx --yes @anthropic-ai/mcpb pack . website-auditor-mcp-<x.y.z>.mcpb
   npm ci            # restore dev deps
   ```

4. `npm publish` — `prepublishOnly` re-runs typecheck + tests, and a published
   version can never be replaced.

5. `mcp-publisher publish` — needs `mcp-publisher login github` first. **This is
   the step that was missed three releases running.**

   **Registry tokens live 300 seconds from issue.** That is the whole lifetime,
   not the remainder — so logging in at the start of a release and publishing at
   the end never works: typecheck, the suite, the build, `npm publish` and the
   OTP prompt together take far longer than five minutes. Log in *immediately
   before* this step, not before step 1.

   `scripts/release.sh` does this for you. It mints each registry token from a
   GitHub token, with no prompt, right before every publish attempt, handing
   it to `mcp-publisher login github` through `MCP_GITHUB_TOKEN`, not the
   command line. The GitHub token is the first of `MCP_GITHUB_TOKEN`,
   `GH_TOKEN`, `GITHUB_TOKEN` (from the environment) and the `gh` CLI's login
   (`gh auth token`). Before npm, it checks that the account the token belongs
   to owns the registry namespace (the registry issues a token to any account,
   and only refuses the wrong one at publish, after npm), and mints once so an
   outage stops the release while nothing has shipped. A token GitHub refuses
   (a mistyped or revoked `GH_TOKEN`) stops it there too, saying which source
   the token came from.

   **The registry only takes a personal access token** (`ghp_…` or
   `github_pat_…`). A browser `gh auth login` stores an OAuth token (`gho_…`),
   which the registry answers with 401 "This type of token is not accepted"
   (1.0.33). The script recognises such a token by its prefix and, from a
   terminal, logs in by the GitHub device flow before each registry attempt
   instead; without a terminal it stops before npm. To release with no
   prompt, give it a fine-grained personal access token owned by
   `SpikeyCoder`, as 1.0.33 was released with:

   ```
   GH_TOKEN=github_pat_… npm run release
   ```

   With no GitHub token at all it needs a terminal for the device flow; with
   neither, it stops before npm. An earlier version demanded 300s of remaining life up front, which no
   token can ever have, and every release aborted on a message telling you to
   refresh a token that was already as fresh as tokens get.

   **Dependencies must match the lockfile.** Before anything is checked,
   the script compares `node_modules` with `package-lock.json` (through npm's
   own record, `node_modules/.package-lock.json`) and runs `npm ci` if they
   differ, in a `--dry-run` too: that publishes nothing, but does reinstall
   `node_modules`. 1.0.33's run followed a `git pull` that moved zod from 3 to 4;
   `node_modules` still held zod 3, and the typecheck failed on its types.

   **npm must serve the version before the registry is asked.** The registry
   validates a publish against npm, and right after `npm publish` npm may not
   serve the new version yet. 1.0.25 was refused with "version '1.0.25' was not
   found", published once, and stopped. The script now waits for
   `https://registry.npmjs.org/<pkg>/<version>` to answer, then tries the
   registry up to five times with backoff. A token mint that fails counts as
   a failed attempt too, and its error is shown with the token masked.

   **If it still ends half-published, run it again** as it says:
   `npm run release`, or `npm run release -- --yes` from a shell with no
   terminal (there is nothing to answer the confirm prompt there). It skips
   npm, which already has the version and so needs no npm login or one-time
   password, and finishes the bundle and the registry. Once both channels have
   the version, a run packs the `.mcpb` for the GitHub release, publishes
   nothing, and needs no credentials at all. It packs only if the files that
   decide what the bundle runs and shows (`src`, the manifests, the lockfile,
   `tsconfig.json`, `README.md`, `LICENSE`, `icon.png`, `.mcpbignore`) match
   the commit npm published that version from
   (`npm view <pkg>@<version> gitHead`), and not at all if npm cannot say
   which commit that was; changes since then need a version bump, not a
   bundle under the old name. The `.mcpb` is packed before anything is published, so a later
   failure can't lose it.

6. `gh release create v<x.y.z> website-auditor-mcp-<x.y.z>.mcpb` so `.mcpb`
   users have a canonical download.

6b. ~~Submit the `.mcpb` to the Claude Desktop directory.~~ **No longer
   possible** (checked 2026-10-15): *"Desktop extension listings in the
   directory are deprecated, and the directory no longer accepts MCPB
   submissions"* (claude.com/docs/connectors/building/mcpb). Claude users are
   reached by deploying the Claude connector box instead — see
   docs/CLAUDE-CONNECTOR.md, including the plan for existing `.mcpb` users.

7. Confirm it actually landed, rather than assuming:

   ```
   npm view website-auditor-mcp version
   curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=website-auditor&limit=100" \
     | python3 -c "import json,sys;[print(e['server']['version'],(e.get('_meta') or {}).get('io.modelcontextprotocol.registry/official',{}).get('isLatest')) for e in json.load(sys.stdin)['servers']]"
   ```

   Expect exactly one `True` — the version you just published. **The registry
   nests the record under a `server` key** (`{"server": {...}, "_meta": {...}}`).
   An earlier version of this snippet read `version` off the outer object, so it
   printed `None` for every entry no matter what was published, and answered
   "did it land?" with a column of nulls that looked like a registry outage
   rather than a broken query. Caught during the 1.0.17 release. If this ever
   prints `None` again, the response shape moved — fix the query before
   concluding anything about the release.

   Then watch `mcp_events.server_version` and `api_request_logs.mcp_version`
   for the new string. Until one real client reports it, the release has not
   reached anybody — that is the check that would have caught this.

## The Claude Desktop directory — the fourth channel

> **Closed to new versions as of 2026-10-15.** Anthropic's connector docs moved
> to claude.com/docs, and those docs say the directory no longer accepts
> `.mcpb` submissions. The remote-server form (clau.de/mcp-directory-submission)
> now redirects to claude.com/docs/directory/publish. The desktop-extension
> form linked below still resolves, but don't use it. Remote servers are submitted through claude.ai/directory/manage
> as connectors. Kept below as the record of how the listing was maintained.

**Nothing in steps 1–7 touches it.** It is a curated catalogue with its own
submission form and a human review queue, separate from npm and from
registry.modelcontextprotocol.io. Anthropic's docs are explicit: *"Desktop
extensions (MCPB) use a separate submission form and don't require the
portal."*

This is why the listing sat at 1.0.6 while npm and the registry reached
1.0.11: `mcp-publisher publish` does nothing for it, and no amount of waiting
would have changed that. There is no propagation delay to ride out — there is a
submission nobody had made.

    https://clau.de/desktop-extention-submission

Increment `version` in manifest.json and leave `name` unchanged; that is what
marks it an update rather than a new listing. Attach the packed
`.mcpb` from step 3.

**There is no published SLA.** Anthropic states only *"Review times vary with
queue volume."* Once a version is approved, directory-installed extensions
update automatically — also with no stated interval. Privately distributed
`.mcpb` files never auto-update at all.

So: treat this channel as asynchronous and unbounded. Submit it, then keep
shipping; do not block a release on it, and do not assume it followed.

### Requirements, audited 2026-08-04, re-audited 2026-08-13 and 2026-09-02

Local connectors are held to a stricter bar than remote ones, and the docs
warn that *"Missing or incomplete privacy policies result in immediate
rejection."* `get_sample_audit` makes this a local connector, so all of it
applies:

| Requirement | State |
|---|---|
| `privacy_policies` array in manifest.json (needs manifest_version ≥ 0.2) | PASS — `["https://website-auditor.io/privacy"]`, manifest_version 0.3 |
| "Privacy Policy" section in README.md | PASS — README.md line ~240 |
| HTTPS privacy URL that resolves | PASS — 200 |
| Policy covers collection, use/storage, third-party sharing, retention, contact | PASS — all five present on the live page |
| Every tool carries a `title` | PASS — 15/15 |
| Every tool carries `readOnlyHint` or `destructiveHint` | PASS — 15/15, from each tool's declared effect: the EFFECTS table in src/tools/registry.ts |

The **submission form itself** states four more, which this table missed
through the 1.0.16 submission because they live on the form rather than in the
docs. Added 2026-08-13:

| Form requirement | State |
|---|---|
| Publicly available on GitHub | PASS |
| Built with Node.js | PASS |
| `author` field in manifest.json points at your GitHub profile | PASS since 1.0.18 — `https://github.com/SpikeyCoder`. Was the site URL (homepage covers that) through 1.0.17 |
| **MIT licensed** | PASS since 2026-08-13 — the repo was relicensed from Elastic-2.0 |

The MIT row had no cheap workaround: unlike the Cursor Marketplace — where
only `cursor-plugin/` is distributed, so MIT-licensing that directory settled
it — the `.mcpb` **is** the server, so meeting it meant relicensing. Done
deliberately, on the understanding that this repo is the *client* for the
Website Auditor API: the audit engine (chaos_tester) and the API
(website-auditor-api) are separate products under their own terms, and a fork
still needs a `wa_` key against a real account to audit anything.

**The 1.0.17 bundle now in review was submitted under Elastic-2.0.** The
relicense reaches reviewers on the next release; it is not worth resubmitting
for on its own.

Re-check these before each submission rather than assuming: the privacy page
is served by a different repo (chaos_tester), so it can regress without any
change landing here.

## Verifying a build without the directory

Installing the packed `.mcpb` from Settings → Extensions bypasses the review
queue entirely and is the fastest way to prove a build end to end. That is how
1.0.10 was confirmed to report `server_version` and `install_id` at all.

## Free audits in ChatGPT (`WA_FREE_AUDITS`)

Off by default and set only on the hosted ChatGPT service. Order matters:
chaos_tester (per-account guard) first, then website-auditor-api (merged and
deployed, flag still off), then this server (deployed, flag still off); then
turn it on in the API, then here.

Turn on:

```sh
gcloud run services update website-auditor-api --region us-central1 --update-env-vars FREE_CHATGPT_AUDITS=on
gcloud run services update website-auditor-mcp --region us-central1 --update-env-vars WA_FREE_AUDITS=chatgpt
```

The API's variable is wiped by its next deploy unless the repository variable
`FREE_CHATGPT_AUDITS` is set to `on` as well (its `deploy.yml` replaces the
environment). `WA_FREE_AUDITS=chatgpt` is ignored on `website-auditor-mcp-claude`;
that service has its own value, below. Turn off: the same two commands with `FREE_CHATGPT_AUDITS=off`
and `WA_FREE_AUDITS=off` (either one alone also ends the free audit: the tools
stop offering it, or the API refuses it; set `WA_FREE_AUDITS=off` first or
together, because the texts now state the allowance as fact and the API's flag
off alone leaves them promising what it refuses). `gcloud run deploy --source .` keeps
the service's environment, so a plain release does not change the flag.

With the flag on, what said an audit needs a plan says the allowance (`3 audits
a month are free on an account connected through ChatGPT that has no plan;
weekly tracking of a site and more are not included in the free audits`; no paid plan is named,
priced or trialled) on this service too:

- the descriptions of `run_audit` and `get_ai_visibility` (the allowance),
  `get_report` (what an account with free audits can read) and
  `get_sample_audit` (what a real audit has);
- the instructions' billing paragraph, their not-connected clause and PRO_REQUIRED
  clause (which now says the tool is not in the plan, not that audits need one),
  and the sentence after the opening of the FREE AUDITS paragraph;
- the end of the FREE AUDITS paragraph, which says that a free account's own limit
  (`details.reason` `free_audit_limit`) is not a missing plan and when it clears,
  in the same words as Claude's paragraph (one shared constant), replacing the
  closing clause that said the answer above applies unchanged to every
  PRO_REQUIRED;
- the `AUTH_REQUIRED` and `check_upgrade_status` answers a visitor with no
  connection gets, and the sample audit's note, which any caller not on a pasted
  key reads, a connected member too (the tool looks up no tier).

That is new text on the service OpenAI's daily scan reads.

### The same free audit in Claude's connector (`WA_FREE_AUDITS=claude`)

The same audit, limits and engine guard for an account connected through
Claude's connector, set only on `website-auditor-mcp-claude`. The API's flag is
`FREE_CLAUDE_AUDITS`, which its `deploy.yml` deploys `on` unless the repository
variable says otherwise. Order matters: deploy this server's release with
`claude` support to **both** services before the API. From that release on, a
service takes only its own channel's grant (`free_audits.channel`), so the
Claude service without `WA_FREE_AUDITS=claude` gates the tools as before and
the ChatGPT service refuses a Claude connection's grant. Earlier releases take
any grant, so with the API deployed first a Claude connection that reaches the
ChatGPT service is offered the free audit there (the same audit, counted
against the same allowance). Turn on, once that release is on
`website-auditor-mcp-claude`:

```sh
gcloud run services update website-auditor-mcp-claude --region us-central1 --update-env-vars WA_FREE_AUDITS=claude
```

The flag takes effect only when the whole Claude shape is there (`src/config.ts`): `WA_LINK_CHANNEL=claude`,
`WA_TOOL_COPY=neutral` and `WA_UPSELL_STYLE` link or unset. Without any one of them it is ignored without a
word, and the service goes on saying that audits need a subscription. Check the endpoint, not the setting: the
`initialize` reply's instructions carry the FREE AUDITS paragraph and "3 audits a month" when it took (the
Verify curl in docs/CLAUDE-CONNECTOR.md, with `initialize` in place of the tool call).

It adds no `next_steps` there; the server instructions gain one descriptive
FREE AUDITS paragraph. With the flag on, what said an audit needs a plan says
the allowance (`3 audits a month are free on an account connected through
Claude that has no plan`, then what a plan adds) instead, so the reviewed
neutral copy changes on this service:

- the descriptions of `run_audit`, `get_ai_visibility`, `get_report` and
  `get_sample_audit` ("Requires a Website Auditor subscription" in the first
  three, "needs a subscription" in the last): the first two say the allowance,
  `get_report` what an account with free audits can read, `get_sample_audit`
  what a real audit has;
- the instructions' billing paragraph ("Auditing real domains needs a Website
  Auditor subscription"), the not-connected clause of their error guidance, and
  the sentence after the opening of the FREE AUDITS paragraph (which no longer
  points at a "plan sentence" that said audits need a plan);
- the answers a visitor with no connection gets, `AUTH_REQUIRED` and
  `check_upgrade_status`, and the sample audit's note, which any caller not on
  a pasted key reads, a connected member too (the tool looks up no tier).

`check_upgrade_status` for an account the API does not mark is unchanged: this
server refuses it an audit. The directory listing text in
docs/CLAUDE-CONNECTOR.md says "3 audits a month are free" too: submit it only
once the flag is on here, and put "audits need a Pro subscription" back when
turning the flag off.

Turn off: `WA_FREE_AUDITS=off` there (first, or together with the API's flag:
the texts state the allowance as fact), or the API's repository variable
`FREE_CLAUDE_AUDITS=off` and a deploy (either one alone ends it).

### The same free audit in Google Antigravity (`WA_FREE_AUDITS=antigravity`)

The same audit, limits and shared allowance for an account connected through
Google Antigravity, set only on `website-auditor-mcp-agents`. The API's flag is
`FREE_ANTIGRAVITY_AUDITS`, which its `deploy.yml` deploys `on` unless the
repository variable says otherwise. Order matters, because this server states
the allowance as fact: deploy the API first, then this server's release (1.0.34
or later) to all three services, then turn it on at once:

```sh
gcloud run services update website-auditor-mcp-agents --region us-central1 --update-env-vars WA_FREE_AUDITS=antigravity
```

People install the plugin from `main`, and its text promises the free audits. So
merge 1.0.34 only once the API grants them, and deploy and turn it on straight
after merging: until then this service refuses the audit the plugin promises.

It takes effect only with the agents service's own shape (`src/config.ts`):
`WA_TOOL_COPY=neutral`, `WA_LINK_CHANNEL` unset or `mcp`, and `WA_UPSELL_STYLE`
link or unset. Check the endpoint: `initialize`'s instructions say "3 audits a
month are free on an account connected through Google Antigravity".

Unlike Claude's, this service also states the trial and the price up front, the
trial first (`statesTermsUpFront`): in the instructions' billing paragraph, the
descriptions of the tools that need a subscription, and the monthly cap.

Turn off: `WA_FREE_AUDITS=off` there first, or together with the API's flag.
