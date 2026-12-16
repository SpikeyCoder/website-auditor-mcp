---
name: compare-to-competitor
description: Compare the user's website against a named competitor in AI assistant answers — where the rival gets named and they don't. Use when the user asks how they stack up against a competitor or why AI assistants recommend a rival instead of them.
---

1. Make sure you have both domains — the user's own website and the
   competitor's. Ask for whichever is missing.
2. Call `compare_competitors` with the user's site as the domain and the rival
   as the competitor.
3. Report where the competitor gets named and the user's site does not, and
   what is different about how each one is described.

If the tool call is refused because the user has not signed in, start your reply
with these steps, complete and in this order. "Open /plugin" alone is not enough:
the sign-in option is hidden until the plugin's row is opened.

In the Antigravity CLI:

1. Type `/plugin` with nothing after it and press Enter.
2. Select **website-auditor** (it says "needs sign-in") and press Enter.
3. Press the down arrow to **Sign in...** and press Enter.
4. Sign in to Website Auditor in the browser. If the CLI asks for a code, paste
   the one the browser shows.

In the Antigravity App: open Customizations > Installed and click Authenticate
next to the Website Auditor server.

Then call `get_sample_audit` so the user sees
exactly what the real check returns, and tell them what it would take to run it
for real.

If `get_sample_audit` is refused too, that is the same refusal: Antigravity closes
the connection after it. Do not say the sample needs an account. Say that
`/see-sample-report` shows it without one in a new session.
