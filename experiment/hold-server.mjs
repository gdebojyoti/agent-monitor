// Local HTTP server for the scratch project's `http` hooks. It Holds
// PermissionRequest and AskUserQuestion requests, then Falls through (empty
// 200) or answers allow/deny, depending on --mode. Every request, response and
// early disconnect is logged to hold-server.jsonl and the console.
//
//   node experiment/hold-server.mjs [--mode fallthrough|allow|deny] [--hold 20]
//                                   [--question-hold 40] [--secret <value>]
//
// Holds longer than the defaults outlast the scratch hooks' timeouts (Hold + 10s).
import fs from "node:fs";
import http from "node:http";
import { parseArgs } from "node:util";
import { planResponse, SECRET_HEADER } from "./lib/hold.mjs";
import {
  logDir,
  holdServerLogPath,
  HOLD_SERVER_PORT,
  DEFAULT_HOLD_SECONDS,
  DEFAULT_QUESTION_HOLD_SECONDS,
} from "./paths.mjs";

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "fallthrough" },
    hold: { type: "string", default: String(DEFAULT_HOLD_SECONDS) },
    "question-hold": { type: "string", default: String(DEFAULT_QUESTION_HOLD_SECONDS) },
    secret: { type: "string" },
  },
});

if (!["fallthrough", "allow", "deny"].includes(values.mode)) {
  console.error(`Unknown --mode ${values.mode}. Use fallthrough, allow or deny.`);
  process.exit(1);
}

const config = {
  mode: values.mode,
  holdSeconds: Number(values.hold),
  questionHoldSeconds: Number(values["question-hold"]),
  secret: values.secret,
};

fs.mkdirSync(logDir, { recursive: true });
let nextId = 1;

function log(entry) {
  const line = { at: new Date().toISOString(), ...entry };
  fs.appendFileSync(holdServerLogPath, JSON.stringify(line) + "\n");
  const { payload, ...summary } = line;
  console.log(JSON.stringify(summary));
}

function describeSecret(headers) {
  const value = headers[SECRET_HEADER];
  if (value === undefined) return "absent";
  return value === "" ? "empty" : "present";
}

const server = http.createServer((req, res) => {
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    const id = nextId++;
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = { unparsed: raw };
    }
    const plan = planResponse({ payload, headers: req.headers }, config);
    log({
      id,
      kind: "received",
      path: req.url,
      event: payload.hook_event_name,
      tool: payload.tool_name,
      session: payload.session_id,
      secretHeader: describeSecret(req.headers),
      holdMs: plan.holdMs,
      response: plan.body ? "decision" : plan.status === 200 ? "empty 200" : String(plan.status),
      payload,
    });

    let finished = false;
    const timer = setTimeout(() => {
      finished = true;
      res.writeHead(plan.status, plan.body ? { "Content-Type": "application/json" } : {});
      res.end(plan.body);
      log({ id, kind: "responded", status: plan.status, body: plan.body || "(empty)" });
    }, plan.holdMs);

    // Claude Code giving up on the request (e.g. answered in VS Code, or hook timeout).
    res.on("close", () => {
      if (!finished) {
        clearTimeout(timer);
        log({ id, kind: "client-closed-before-response" });
      }
    });
  });
});

server.listen(HOLD_SERVER_PORT, "127.0.0.1", () => {
  console.log(
    `Hold server on http://127.0.0.1:${HOLD_SERVER_PORT} — mode ${config.mode}, ` +
      `Hold ${config.holdSeconds}s, question Hold ${config.questionHoldSeconds}s, ` +
      `secret ${config.secret ? "enforced" : "not enforced"}. Logging to ${holdServerLogPath}`,
  );
});
