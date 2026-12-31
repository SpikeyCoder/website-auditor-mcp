#!/usr/bin/env node
//
// Do the two hosted services run the same server?
//
// The ChatGPT service (website-auditor-mcp) and the Claude service (website-auditor-mcp-claude) are one source
// deployed twice, by hand (the release runbook). Deploying one leaves the other's users on the old build, and a deploy from
// the wrong folder replaces a service with another app: the deploy finishes normally and the tools answer 404.
// Nothing warned of either, so after a hosted release, run:
//
//   npm run check:hosted                       # do the two agree?
//   npm run check:hosted -- --expect 1.0.33    # ...and are they on the version just released?
//
// It asks each service the three read-only questions a client asks first: GET /health, then initialize and
// tools/list on /mcp. It calls no tool and needs no account. What it checks: each service answers as this server
// (/health says {"ok":true,"version":...}); /health and initialize name the same version; the two services name the
// same version (and --expect's); they list the same tool names. What it cannot see: two builds of one version number
// look alike (the release runbook: check the endpoint, not the number), and each service's instructions and tool
// descriptions differ by design (the Claude connector's copy is neutral), so they are not compared.
//
// Exit status: 0 they agree; 1 they answer as this server but disagree; 2 a service does not answer as this server
// (unreachable, another app, an unexpected reply), or the command line is wrong (an unknown flag, a flag with no value,
// the same address twice): the output says which.
//
//   --chatgpt <url>   default https://mcp.website-auditor.io
//   --claude <url>    default https://claude-mcp.website-auditor.io
//   --expect <ver>    also require this version on both
//

const DEFAULTS = {
  chatgpt: "https://mcp.website-auditor.io",
  claude: "https://claude-mcp.website-auditor.io",
};
const TIMEOUT_MS = 20_000;

function parseArgs(argv) {
  const opts = { chatgpt: DEFAULTS.chatgpt, claude: DEFAULTS.claude, expect: undefined };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--help" || flag === "-h") return { help: true };
    if (flag === "--chatgpt" || flag === "--claude" || flag === "--expect") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(`${flag} needs a value`);
      opts[flag.slice(2)] = flag === "--expect" ? value : value.replace(/\/+$/, "");
    } else {
      throw new Error(`unknown argument ${flag}`);
    }
  }
  return opts;
}

/** A reply that is JSON, or an event stream carrying one JSON message. */
function parseReply(text) {
  const framed = /^data: (.*)$/m.exec(text);
  return JSON.parse(framed ? framed[1] : text);
}

async function rpc(base, method, id, params) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check-hosted", version: "1" } } : (params ?? {}),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${method} answered HTTP ${res.status}`);
  const body = parseReply(await res.text());
  if (!body || typeof body !== "object" || !body.result) throw new Error(`${method} answered no result`);
  return body.result;
}

/** Every tool the service lists: tools/list may come in pages (a `nextCursor`), and a partial list would compare wrongly. */
async function listTools(base) {
  const all = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const result = await rpc(base, "tools/list", 2 + page, cursor === undefined ? {} : { cursor });
    if (!Array.isArray(result.tools)) return { tools: undefined };
    all.push(...result.tools);
    if (typeof result.nextCursor !== "string" || result.nextCursor === "") return { tools: all };
    cursor = result.nextCursor;
  }
  throw new Error("tools/list kept paging after 20 pages");
}

/**
 * What one service says it is. Throws a one-line reason when it does not answer as this server: unreachable, another
 * app's /health, or a reply of the wrong shape.
 */
async function ask(base) {
  let res;
  try {
    res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new Error(`could not be reached (${e instanceof Error ? e.message : e})`);
  }
  const wrongCode =
    "The wrong code may be live (a deploy from another repository's folder): send traffic back to the last good revision (the release runbook).";
  let text;
  try {
    text = await res.text();
  } catch (e) {
    throw new Error(`could not be read (${e instanceof Error ? e.message : e})`);
  }
  let health;
  try {
    health = JSON.parse(text);
  } catch {
    health = undefined;
  }
  if (!res.ok || !health || health.ok !== true || typeof health.version !== "string") {
    throw new Error(
      `not this server: /health answered HTTP ${res.status}${health === undefined ? " with no JSON" : ` ${JSON.stringify(health)}`}, ` +
        `not {"ok":true,"version":...}. ${wrongCode}`,
    );
  }
  let init;
  let tools;
  try {
    init = await rpc(base, "initialize", 1);
    tools = await listTools(base);
  } catch (e) {
    throw new Error(`not this server: /health is right but ${e instanceof Error ? e.message : e}`);
  }
  const initVersion = init.serverInfo && init.serverInfo.version;
  if (typeof initVersion !== "string" || !Array.isArray(tools.tools)) {
    throw new Error("not this server: initialize or tools/list answered in a shape this server does not use");
  }
  const names = tools.tools.map((t) => (t && typeof t.name === "string" ? t.name : undefined));
  if (names.some((n) => n === undefined || n === "") || new Set(names).size !== names.length) {
    throw new Error("not this server: tools/list has an entry with no name, or lists a tool twice");
  }
  return { health: health.version, initialize: initVersion, tools: names.sort() };
}

/**
 * Compares what the two services said. `a` and `b` are `{ name, base, said }` or `{ name, base, error }`.
 * Returns { code, lines }.
 */
function compare(a, b, expectVersion) {
  const lines = [];
  const services = [a, b];
  let code = 0;
  for (const s of services) {
    if (s.error) {
      lines.push(`${s.name.padEnd(8)} ${s.base}  ${s.error}`);
      code = 2;
    } else {
      lines.push(`${s.name.padEnd(8)} ${s.base}  version ${s.said.health}  ${s.said.tools.length} tools`);
    }
  }
  if (code === 2) return { code, lines: [...lines, "At least one service does not answer as this server, so they cannot be compared."] };

  const problems = [];
  for (const s of services) {
    if (s.said.health !== s.said.initialize) {
      problems.push(`${s.name}: /health says ${s.said.health} but initialize says ${s.said.initialize} (traffic may be split across two builds)`);
    }
  }
  if (a.said.health !== b.said.health) {
    problems.push(`${a.name} is on ${a.said.health} and ${b.name} is on ${b.said.health}: deploy the older one (the release runbook)`);
  }
  const onlyA = a.said.tools.filter((t) => !b.said.tools.includes(t));
  const onlyB = b.said.tools.filter((t) => !a.said.tools.includes(t));
  if (onlyA.length) problems.push(`only ${a.name} lists: ${onlyA.join(", ")}`);
  if (onlyB.length) problems.push(`only ${b.name} lists: ${onlyB.join(", ")}`);
  if (expectVersion !== undefined) {
    for (const s of services) {
      if (s.said.health !== expectVersion) problems.push(`${s.name} is on ${s.said.health}, not the expected ${expectVersion}`);
    }
  }
  if (problems.length) return { code: 1, lines: [...lines, ...problems.map((p) => `DISAGREE: ${p}`)] };
  return {
    code: 0,
    lines: [...lines, `The two services agree: version ${a.said.health}, ${a.said.tools.length} tools.`],
  };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\nUsage: node scripts/check-hosted.mjs [--chatgpt <url>] [--claude <url>] [--expect <version>]`);
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log("Usage: node scripts/check-hosted.mjs [--chatgpt <url>] [--claude <url>] [--expect <version>]\nSee the comment at the top of this file.");
    return;
  }
  if (opts.chatgpt === opts.claude) {
    console.error(`--chatgpt and --claude are the same address (${opts.chatgpt}): comparing a service with itself would always agree.`);
    process.exitCode = 2;
    return;
  }
  const entries = [
    { name: "ChatGPT", base: opts.chatgpt },
    { name: "Claude", base: opts.claude },
  ];
  const [a, b] = await Promise.all(
    entries.map(async ({ name, base }) => {
      try {
        return { name, base, said: await ask(base) };
      } catch (e) {
        return { name, base, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  const { code, lines } = compare(a, b, opts.expect);
  console.log(lines.join("\n"));
  process.exitCode = code;
}

await main();
