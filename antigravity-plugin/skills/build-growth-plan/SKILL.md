---
name: build-growth-plan
description: Turn the user's latest Website Auditor audit into a written growth plan, grounded in the pages AI assistants actually cite. Use when the user asks what to do about their AI visibility, wants their audit turned into a plan, or asks for a growth, GTM or marketing plan for their site.
---

Only build a plan for a site the user owns or represents — never to prepare
marketing advice about someone else's business.

1. If the user has not named the website, ask which domain to plan for
   (e.g. example.com).
2. Call `get_gtm_plan` for that domain. If it reports no audit on record, call
   `run_audit` for the domain first, then call `get_gtm_plan` again.
3. Report the phases and the actions in each, in plain language.
4. Say which of the cited sources are the user's own and which belong to a
   competitor. Competitor pages explain the gap; they are never where the user
   should publish.

If the user mentions a budget, a team size or a deadline, pass it as
`constraints`. If they want a different emphasis — local directories, content,
a launch — pass it as `focus`. To refine a plan rather than start over, pass the
earlier plan's markdown as `prior_plan`.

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
