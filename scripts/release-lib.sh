# The steps of scripts/release.sh that talk to the outside world, kept apart
# so tests/releaseFinishesWhatItStarts.test.ts can drive them against stubs.
# Sourced, never run. Each returns non-zero rather than exiting, so the caller
# decides what a failure means.
#
# Why they exist (1.0.25, 2026-09-26): npm published, and the MCP registry,
# asked in the same breath, answered 400 "NPM package exists, but version
# '1.0.25' was not found". npm had not served it yet. One attempt, then a
# HALF-PUBLISHED exit, and no .mcpb.

# Seconds are multiplied by this; tests set it to 0.
RELEASE_BACKOFF_SCALE="${RELEASE_BACKOFF_SCALE:-1}"

release_sleep() { sleep $(( $1 * RELEASE_BACKOFF_SCALE )); }

# How to run the release again, as this run was run: <yes> is 1 for --yes. A
# terminal without --yes keeps the confirm prompt; a shell with no terminal
# cannot answer it, so it needs --yes.
release_rerun_hint() {
  if [ "$1" = 1 ] || [ ! -t 0 ]; then echo "npm run release -- --yes"; else echo "npm run release"; fi
}

# THE GITHUB TOKEN A REGISTRY TOKEN IS MINTED FROM (1.0.33, 2026-12-11).
# One the user supplies wins over the gh login: MCP_GITHUB_TOKEN (what
# mcp-publisher itself reads), then GH_TOKEN, then GITHUB_TOKEN (the order gh
# reads them in), then `gh auth token`. The registry only exchanges a personal
# access token (ghp_…, github_pat_…). A browser `gh auth login` stores an OAuth
# token (gho_…), which the registry answers with 401 "This type of token is
# not accepted", so such a token is recognised by its prefix, before anything
# ships, and never sent.
#
# release_pick_token assigns RELEASE_TOKEN and RELEASE_TOKEN_SRC in its
# caller's scope (declare them local there), so the token never passes through
# a command substitution or argv. Callers turn xtrace off first.
release_pick_token() {
  local t
  RELEASE_TOKEN=""; RELEASE_TOKEN_SRC=""
  if [ -n "${MCP_GITHUB_TOKEN:-}" ]; then
    RELEASE_TOKEN=$MCP_GITHUB_TOKEN; RELEASE_TOKEN_SRC="MCP_GITHUB_TOKEN"
  elif [ -n "${GH_TOKEN:-}" ]; then
    RELEASE_TOKEN=$GH_TOKEN; RELEASE_TOKEN_SRC="GH_TOKEN"
  elif [ -n "${GITHUB_TOKEN:-}" ]; then
    RELEASE_TOKEN=$GITHUB_TOKEN; RELEASE_TOKEN_SRC="GITHUB_TOKEN"
  elif command -v gh >/dev/null 2>&1 && t=$(gh auth token 2>/dev/null) && [ -n "$t" ]; then
    RELEASE_TOKEN=$t; RELEASE_TOKEN_SRC="the gh login"
  fi
}

# What kind of token <token> is, by its prefix alone: "pat" (the registry takes
# it), "refused:<prefix>" (an OAuth, user-to-server, server-to-server or
# refresh token, which it does not), "none", or "other" (no known prefix: left
# for the registry to judge).
release_token_kind() {
  case "$1" in
    "") echo none ;;
    ghp_*|github_pat_*) echo pat ;;
    gho_*|ghu_*|ghs_*|ghr_*) echo "refused:${1:0:4}" ;;
    *) echo other ;;
  esac
}

# Runs "$@" with xtrace off, restoring it after: bash -x would print a token.
release_no_xtrace() {
  local xtrace=0 rc=0
  case $- in *x*) xtrace=1; set +x ;; esac
  "$@" || rc=$?
  [ "$xtrace" = 1 ] && set -x
  return "$rc"
}

# Prints "<source>|<kind>" for the token a mint would use, never the token.
release_token_info() { release_no_xtrace release_token_info_inner; }
release_token_info_inner() {
  local RELEASE_TOKEN RELEASE_TOKEN_SRC
  release_pick_token
  printf '%s|%s\n' "${RELEASE_TOKEN_SRC:-none}" "$(release_token_kind "$RELEASE_TOKEN")"
}

# Prints the GitHub login the minting token belongs to, asking GitHub with
# that token itself (GH_TOKEN for this one gh call), so a token supplied by
# environment is checked, not whatever gh is logged in as. A refused token
# makes `gh api` print GitHub's error body on stdout and exit non-zero; that
# body is never taken for a login. Returns 3 when GitHub refused the token
# (Bad credentials), 1 when the login could not be read for another reason.
release_token_login() { release_no_xtrace release_token_login_inner; }
release_token_login_inner() {
  local RELEASE_TOKEN RELEASE_TOKEN_SRC out rc=0
  release_pick_token
  [ -n "$RELEASE_TOKEN" ] && command -v gh >/dev/null 2>&1 || return 1
  out=$(GH_TOKEN="$RELEASE_TOKEN" gh api user --jq .login 2>&1) || rc=$?
  if [ "$rc" = 0 ] && [[ "$out" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,38})$ ]]; then
    printf '%s\n' "$out"
    return 0
  fi
  case "$out" in *"Bad credentials"*|*"HTTP 401"*) return 3 ;; esac
  return 1
}

# Mint a registry token. The registry issues tokens that live 300s, so one
# minted at the start of a release is dead by the end of it. Minting from a
# GitHub token (release_pick_token) needs no prompt, so it can happen right
# before every publish attempt. Without one the registry takes, the device
# flow needs a terminal.
# The GitHub token reaches mcp-publisher through MCP_GITHUB_TOKEN, which it
# reads when --token is not given, so it never sits in the process list; it is
# never printed, and is masked out of any error shown.
# Returns 2 when minting is impossible here (no usable token, no terminal),
# which no retry can fix; 1 when an attempt failed.
release_mint_token() { release_no_xtrace release_mint_token_inner; }

release_mint_token_inner() {
  local RELEASE_TOKEN RELEASE_TOKEN_SRC kind out
  release_pick_token
  kind=$(release_token_kind "$RELEASE_TOKEN")
  case "$kind" in
    pat|other)
      if out=$(MCP_GITHUB_TOKEN="$RELEASE_TOKEN" mcp-publisher login github 2>&1); then
        return 0
      fi
      printf '   ! could not mint a registry token from %s: %s\n' "$RELEASE_TOKEN_SRC" "${out//"$RELEASE_TOKEN"/***}" >&2
      return 1 ;;
  esac
  if [ -t 0 ]; then
    [ "$kind" = none ] \
      || printf '   ! the GitHub token from %s is a %s… token, which the MCP registry does not accept; using the GitHub device flow\n' "$RELEASE_TOKEN_SRC" "${kind#refused:}" >&2
    # Without the token, or mcp-publisher would read it and skip the flow.
    ( unset MCP_GITHUB_TOKEN; mcp-publisher login github )
    return
  fi
  if [ "$kind" = none ]; then
    printf '   ! no GitHub token to mint a registry token from (MCP_GITHUB_TOKEN, GH_TOKEN, GITHUB_TOKEN or a gh login), and no terminal for the GitHub device flow\n' >&2
  else
    printf '   ! the GitHub token from %s is a %s… token, which the MCP registry does not accept, and there is no terminal for the GitHub device flow. Set GH_TOKEN to a fine-grained personal access token (github_pat_…) owned by the namespace owner, or run from a terminal\n' "$RELEASE_TOKEN_SRC" "${kind#refused:}" >&2
  fi
  return 2
}

# Whether node_modules holds what package-lock.json says, read from npm's own
# record of what it installed (node_modules/.package-lock.json). 1.0.33
# (2026-12-11): a `git pull` brought zod 3 -> 4 into the lockfile, node_modules
# still held zod 3, and the release's typecheck failed on zod 3's types.
# Every package installed must be the version locked; every package locked
# must be installed, except an optional, devOptional or peer one (a platform
# binary for another OS is locked but never installed). Prints the first mismatch and returns 1;
# returns 0 when they agree, or when nothing is locked and nothing installed.
release_deps_current() {
  node -e '
    const fs = require("fs");
    const read = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
    const lock = read("package-lock.json");
    if (!lock) { console.log("package-lock.json is missing or unreadable"); process.exit(1); }
    const want = lock.packages || {};
    const keys = Object.keys(want).filter((k) => k !== "");
    const hidden = read("node_modules/.package-lock.json");
    if (!hidden && keys.length === 0) process.exit(0);
    if (!hidden) { console.log("node_modules has no record of an install (node_modules/.package-lock.json)"); process.exit(1); }
    const have = hidden.packages || {};
    const name = (k) => k.replace(/^.*node_modules\//, "");
    for (const k of Object.keys(have)) {
      if (k === "") continue;
      if (!want[k]) { console.log(name(k) + " is installed but not in package-lock.json"); process.exit(1); }
      if (want[k].version !== have[k].version) {
        console.log(name(k) + " is " + have[k].version + " in node_modules but " + want[k].version + " in package-lock.json");
        process.exit(1);
      }
    }
    for (const k of keys) {
      const w = want[k];
      if (!have[k] && !w.optional && !w.devOptional && !w.peer && !w.link) {
        console.log(name(k) + " " + w.version + " is in package-lock.json but not installed");
        process.exit(1);
      }
    }
  '
}

# Wait until npm serves <pkg>@<version>: the registry checks npm when it
# validates a publish, and npm takes a moment to serve a new version.
# Backs off 2, 4, 8, 16, 30, 30... seconds.
release_await_npm() {
  local pkg="$1" version="$2" tries="${3:-10}" delay=2 i=1
  while [ "$i" -le "$tries" ]; do
    if curl -fsS --max-time 20 -o /dev/null "https://registry.npmjs.org/${pkg}/${version}" 2>/dev/null; then
      return 0
    fi
    if [ "$i" -lt "$tries" ]; then
      printf '   … npm does not serve %s@%s yet, retrying in %ss (%d/%d)\n' "$pkg" "$version" "$delay" "$i" "$tries"
      release_sleep "$delay"
      delay=$(( delay * 2 )); [ "$delay" -gt 30 ] && delay=30
    else
      printf '   … npm does not serve %s@%s yet (%d/%d)\n' "$pkg" "$version" "$i" "$tries"
    fi
    i=$(( i + 1 ))
  done
  return 1
}

# Publish server.json to the MCP registry, minting a fresh token before each
# attempt and backing off between them (5, 10, 20, 30... seconds). A failed
# mint is a failed attempt like a refused publish; only "cannot mint here at
# all" stops at once.
release_publish_registry() {
  local tries="${1:-5}" delay=5 i=1 minted what
  while [ "$i" -le "$tries" ]; do
    minted=0; release_mint_token || minted=$?
    [ "$minted" = 2 ] && return 1
    if [ "$minted" = 0 ]; then
      mcp-publisher publish && return 0
      what="the registry refused the publish"
    else
      what="could not mint a registry token"
    fi
    if [ "$i" -lt "$tries" ]; then
      printf '   … %s, retrying in %ss (%d/%d)\n' "$what" "$delay" "$i" "$tries"
      release_sleep "$delay"
      delay=$(( delay * 2 )); [ "$delay" -gt 30 ] && delay=30
    else
      printf '   … %s (%d/%d)\n' "$what" "$i" "$tries"
    fi
    i=$(( i + 1 ))
  done
  return 1
}
