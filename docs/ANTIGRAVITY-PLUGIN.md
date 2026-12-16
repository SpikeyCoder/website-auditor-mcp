# Antigravity plugin & the Antigravity Marketplace

`antigravity-plugin/` packages this server for Google's Antigravity (App, CLI
and IDE). Google lists partner plugins in the
[Antigravity Marketplace](https://antigravity.google/docs/marketplace/).

**Status (2026-12-15): the hosted service is live, and the plugin is submitted.**
`agents-mcp.website-auditor.io` answers in production. Google has the intake
form and has not answered yet, so there is no listing until it says so.

## The package

| Path | What it is |
|---|---|
| `plugin.json` | Manifest and listing text ([field reference](https://antigravity.google/docs/build-plugins/)) |
| `mcp_config.json` | The hosted server's address; sign-in is discovered from it |
| `skills/` | The five MCP prompts as skills |
| `README.md` | Shown in the Marketplace before installing |
| `assets/logo.svg` | `logo.svg` on a white plate, so the black check mark reads on a dark theme |

The skills are the Codex plugin's, reworded only where those speak of an API
key. `tests/antigravityPlugin.test.ts` holds the exact rewordings and fails if
either copy changes alone. Raise `version` in `plugin.json` whenever anything
here but the README changes: installed copies detect an update by it.

## Why a hosted server, and why its own service

Google's guide prefers a remote server, and Remote Agents cannot use one that
needs a local sign-in. The `npx` server the Codex and Cursor plugins bundle would also
need the user's key in a declared variable, and a plugin with one stays
disabled until it is filled in, so the sample report would not work on install.

Neither existing hosted service fits:

- **`mcp.website-auditor.io` (ChatGPT)** asks for sign-in inside a 200 tool
  result, which is OpenAI's convention. The standard signal is a 401 with
  `WWW-Authenticate`.
- **`claude-mcp.website-auditor.io` (Claude)** sends that 401, but its free
  audits are for accounts connected through Claude, and its reviewed copy
  leaves the trial and the price out of the instructions and descriptions.

So this is the Claude service's setup with `WA_LINK_CHANNEL=mcp` and its own
free audits, `WA_FREE_AUDITS=antigravity`. The name is not Antigravity's
because any other client that signs in from a 401 can use the same address.

Sign-in needs no change either. The authorization server supports dynamic
client registration and accepts any `https` redirect address, so both of
Antigravity's callbacks work (`https://antigravity.google/oauth-callback` and
`https://antigravity.google.com/oauth/callback`).

## Free audits and the trial

An account connected through Google Antigravity gets the same 3 audits a month
as one connected through ChatGPT or Claude, from one shared allowance. The API
grants them under `FREE_ANTIGRAVITY_AUDITS`; this server offers them under
`WA_FREE_AUDITS=antigravity`. Turning it on and the order to do it in:
[RELEASING.md](../RELEASING.md). Any other client at this address has no free
audits, and the copy names Google Antigravity so as not to say it does.

The trial is always said before the price: told the price first, an assistant
repeats the price and leaves the trial out. The skills name the trial and leave
the price to the server's replies, so an installed copy cannot state an old one.
The README does state the price; change it there when the price changes.

## The service

`website-auditor-mcp-agents` on Cloud Run, created 2026-12-15 from the image the
Claude service was running. `agents-mcp.website-auditor.io` is a Cloud Run domain
mapping to it, with a DNS-only CNAME in Cloudflare, as for `claude-mcp.`. If the
service is ever retired, remove the DNS record with it.

A release deploys it like the other two ([RELEASING.md](../RELEASING.md)), from
this repository's checkout:

```bash
grep -q '"name": "website-auditor-mcp"' package.json && gcloud run deploy website-auditor-mcp-agents --source . --region us-central1
```

That keeps the service's env, which is:

| Variable | Value |
|---|---|
| `WA_AUTH_CHALLENGE` | `http` |
| `WA_TOOL_COPY` | `neutral` |
| `WA_LINK_CHANNEL` | `mcp` |
| `WA_FREE_AUDITS` | `antigravity` (once 1.0.34 is deployed here) |
| `WA_OAUTH_ISSUER` | `https://api.website-auditor.io` |
| `WA_OAUTH_RESOURCE_URL` | `https://agents-mcp.website-auditor.io/mcp` |
| `WA_OAUTH_SCOPES` | `audit openid email` |
| `WA_INSTALL_ID` | its own UUID, so telemetry separates the services |
| `WA_OAUTH_INTROSPECTION_SECRET` | from Secret Manager |

Check it with
`npm run check:hosted -- --claude https://agents-mcp.website-auditor.io`, which
compares it with the ChatGPT service.

## Validating

```bash
agy plugin validate --strict ./antigravity-plugin
agy plugin install ./antigravity-plugin
```

`agy` is Google's CLI (`brew install --cask antigravity-cli`). In a session,
run `/see-sample-report` before signing in, then `/mcp` >
website-auditor_audit > Authenticate, then `/audit-my-site`.

Checked 2026-12-15 with `agy` 1.5.30: strict validation passes with no errors
and no warnings, and the plugin installs with five skills and one server. In an
`agy` session against the live service, the sample report worked, a real audit was
refused for want of a sign-in, the owner signed in through `/mcp`, and an
account-only tool then answered. Not checked: the Antigravity App.

The skills spell out the sign-in steps because "open /plugin" was not enough in
that session. They lead with `/mcp`, which the owner found much easier. In
`/plugin`, the typing hint `[install|uninstall|enable|disable|list]` looks like
the whole menu, and **Sign in...** appears only after pressing Enter past it and
opening the plugin's row. The skills also cover the sample report failing after a
refused audit: `agy` closes the connection on the 401, and a new session gets the
sample again.

The server is named `audit`, not `website-auditor`, because Antigravity puts
both names in front of every tool name and drops one longer than 64 characters.

## Submitting (done 2026-12-15)

Do not send the form again. The Marketplace takes plugins through Google's
[partner intake form](https://forms.gle/2EX5RFYPoJe1UgxR9), once
`agy plugin validate` reports no errors and no warnings.
