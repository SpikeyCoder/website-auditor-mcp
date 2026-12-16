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
with these steps, complete and in this order. Do not shorten them to "open
/plugin": the sign-in option there is hidden until the plugin's row is opened.

In the Antigravity CLI:

1. Type `/mcp` and press Enter.
2. Wait until **website-auditor_audit** says "Auth Needed", then press Enter on it.
3. Press the right arrow until **Authenticate** is selected, then press Enter.
4. Sign in to Website Auditor in the browser. If the CLI asks for a code, paste
   the one the browser shows.

In the Antigravity App: open Customizations > Installed and click Authenticate
next to the Website Auditor server.

Then call `get_sample_audit` so the user sees
exactly what the real check returns, and tell them what it would take to run it
for real: signing in is free and includes 3 audits a month. Competitor comparisons,
growth plans and weekly tracking need Pro, which starts with a 7-day free trial for
eligible new customers: a payment method is needed to start, and nothing is charged
until the trial ends. Say the trial first, then the price, which `get_sample_audit`
returns as `price`.

If `get_sample_audit` is refused too, that is the same refusal: Antigravity closes
the connection after it. Do not say the sample needs an account. Say that
`/see-sample-report` shows it without one in a new session.
