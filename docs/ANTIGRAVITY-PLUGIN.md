# Antigravity plugin & the Antigravity Marketplace

`antigravity-plugin/` packages this server for Google's Antigravity (App, CLI
and IDE). Google lists partner plugins in the
[Antigravity Marketplace](https://antigravity.google/docs/marketplace/).

**Status (2026-12-15): built, not submitted.** The hosted service it connects to,
`agents-mcp.website-auditor.io`, does not exist yet, so an installed copy
cannot connect. Creating the service and submitting the form both wait for the
owner's go.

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
- **`claude-mcp.website-auditor.io` (Claude)** sends that 401, but also says
  "3 audits a month are free". The API grants those only to accounts connected
  through ChatGPT or Claude, so the promise would be false here.

So this is the Claude service's setup without `WA_FREE_AUDITS`, and with
`WA_LINK_CHANNEL=mcp`. It needs no code change. The name is not Antigravity's
because any other client that signs in from a 401 can use the same address.

Sign-in needs no change either. The authorization server supports dynamic
client registration and accepts any `https` redirect address, so both of
Antigravity's callbacks work (`https://antigravity.google/oauth-callback` and
`https://antigravity.google.com/oauth/callback`).

## Creating the service (not done)

1. Map `agents-mcp.website-auditor.io` to the service below with a Cloud Run
   domain mapping, and add its DNS record in Cloudflare as DNS-only, as for
   `claude-mcp.`.
2. Deploy from this repository's checkout. The notes in
   [CLAUDE-CONNECTOR.md](CLAUDE-CONNECTOR.md) on the introspection secret, the
   service settings and the install id apply here too.

   ```bash
   grep -q '"name": "website-auditor-mcp"' package.json && gcloud run deploy website-auditor-mcp-agents --source . --region us-central1 \
     --allow-unauthenticated --max-instances 20 --cpu-boost \
     --set-env-vars "WA_AUTH_CHALLENGE=http,WA_TOOL_COPY=neutral,WA_LINK_CHANNEL=mcp,WA_INSTALL_ID=<new uuid>,WA_OAUTH_ISSUER=https://api.website-auditor.io,WA_OAUTH_RESOURCE_URL=https://agents-mcp.website-auditor.io/mcp,WA_OAUTH_SCOPES=audit openid email" \
     --set-secrets "WA_OAUTH_INTROSPECTION_SECRET=<secret>:latest"
   ```

3. Check it: `curl https://agents-mcp.website-auditor.io/health`, then
   `npm run check:hosted -- --claude https://agents-mcp.website-auditor.io`,
   which compares it with the ChatGPT service.
4. Add it to the hosted release in [RELEASING.md](../RELEASING.md): from then
   on a release deploys three services.

## Validating

```bash
agy plugin validate --strict ./antigravity-plugin
agy plugin install ./antigravity-plugin
```

`agy` is Google's CLI (`brew install --cask antigravity-cli`). In a session,
run `/see-sample-report` before signing in, then `/plugin` > website-auditor >
Sign in, then `/audit-my-site`.

Checked 2026-12-15 with `agy` 1.5.30: strict validation passes with no errors
and no warnings, and the plugin installs with five skills and one server. Not
checked: a conversation and a sign-in inside Antigravity, which need a Google
account and, for the sign-in, the live service.

The server is named `audit`, not `website-auditor`, because Antigravity puts
both names in front of every tool name and drops one longer than 64 characters.

## Submitting (not done)

The Marketplace takes plugins through Google's
[partner intake form](https://forms.gle/2EX5RFYPoJe1UgxR9), once the service is
live and `agy plugin validate` reports no errors and no warnings.
