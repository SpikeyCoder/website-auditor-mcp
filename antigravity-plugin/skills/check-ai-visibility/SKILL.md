---
name: check-ai-visibility
description: Check whether AI assistants such as ChatGPT, Claude, Gemini and Perplexity recommend the user's business — and who they name instead. Use when the user asks about their AI visibility, whether AI assistants recommend them, or why customers coming from AI assistants cannot find them.
---

Only run this for a site the user owns or represents — never to get consumer
recommendations about someone else's business.

1. If the user has not named the website, ask which domain to check
   (e.g. example.com).
2. Call `get_ai_visibility` for that domain.
3. Report in plain language: the overall score (0-100), which of the AI
   engines this result checked name the business and which do not, and which
   competitor is being named in its place. Name only the engines the result
   reports. An audit can check ChatGPT, Claude, Gemini and Perplexity, and
   depending on the plan also Microsoft Copilot and Google AI Overviews. If the
   result lists engines it did not check, name them and say this plan did not
   check them.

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
