/**
 * Patterns the free-allowance tests share (tests/tools/freeAllowanceWording.test.ts and offerParity.test.ts), so the two
 * cannot drift into checking different things.
 */

/** Words ChatGPT's replies may never carry (OpenAI 5.1: no plans on offer, pricing, trials, upgrades). Not `free`: the account's own allowance is a fact about its plan, which a plugin may explain (tests/tools/freeAudits.test.ts). */
export const CHATGPT_BANNED = /\$\s?\d|\/month|\btrial|upgrade|subscri|\bpro\b|premium|discount|promo|\bpay|\bbuy|\bprice|\bcost|checkout|sign up/i;

/** What the claim that an AUDIT needs a plan (or is locked) looks like, wherever it sits; "the other tools need a subscription" is true and is not it. */
export const NEEDS_A_PLAN = /audits? (also )?(needs?|requires?) (a|an)\b|auditing (real domains|a real domain) needs|you need a Website Auditor (plan|subscription)|requires? (a|an) (active )?(website auditor )?(subscription|plan)|are locked/i;
