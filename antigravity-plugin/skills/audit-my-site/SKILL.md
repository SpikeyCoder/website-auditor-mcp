---
name: audit-my-site
description: Run a full Website Auditor audit — AI visibility plus security headers, broken links, performance, and crawlability and markup in one report. Use when the user asks to audit their site, check its security or performance, or is preparing to launch or relaunch a site they own.
---

1. If the user has not named the website, ask which domain to audit.
2. Call `run_audit` for that domain.
3. Summarise the result by category — AI visibility, crawlability and markup,
   security headers, broken links and performance — then list the three
   fixes that would matter most, highest impact first.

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
exactly what the real audit returns, and tell them what it would take to run it
for real.

If `get_sample_audit` is refused too, that is the same refusal: Antigravity closes
the connection after it. Do not say the sample needs an account. Say that
`/see-sample-report` shows it without one in a new session.
