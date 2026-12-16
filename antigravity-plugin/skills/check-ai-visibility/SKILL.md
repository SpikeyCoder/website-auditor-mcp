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

If the tool call is refused because the user has not signed in, tell them how to
sign in (Customizations > Installed > Authenticate in the app, or `/plugin` in the
CLI). Then call `get_sample_audit` so the user sees
exactly what the real check returns, and tell them what it would take to run it
for real.
