// Forwards one Claude Code hook event to the Agent Monitor overlay.
//
// Claude Code runs this as a `command` hook in exec form (`node <this file>`)
// for the events that can't use an `http` hook: SessionStart, which supports
// only command hooks, and later the events that Hold (ADR 0002). It posts the
// payload from stdin to the overlay with the shared secret and waits. For the
// events that Hold (PermissionRequest, PreToolUse) it prints the overlay's
// answer; for every other event it prints nothing.
//
// It must never get in a Session's way. If the overlay isn't running, rejects
// the request or answers with nothing, it prints nothing. It always exits 0
// and never writes to stderr.
//
// Settings, read from its own environment:
//   AGENT_MONITOR_SECRET  the shared secret (required)
//   AGENT_MONITOR_PORT    the overlay's port (default 47820, as in src/main/config.ts)
//
// Plain Node 24 with no dependencies, so it runs straight from the repo.

const DEFAULT_PORT = 47820;
const SECRET_HEADER = "x-agent-monitor-secret";

// Only the events that Hold get an answer from the overlay. Everything else only reports,
// and its output is never printed: Claude Code adds SessionStart's output to the Session's
// context, so whatever is listening on the port mustn't be able to put words there.
const EVENTS_WITH_ANSWERS = new Set(["PermissionRequest", "PreToolUse"]);

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/** The overlay's answer to print, or "" for none. */
async function forward() {
  const secret = process.env.AGENT_MONITOR_SECRET;
  if (!secret) return "";
  const rawPort = process.env.AGENT_MONITOR_PORT?.trim();
  const port = rawPort ? Number(rawPort) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return "";

  const body = await readStdin();
  const event = JSON.parse(body).hook_event_name;
  if (typeof event !== "string") return "";

  const res = await fetch(`http://127.0.0.1:${port}/hooks/${encodeURIComponent(event)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [SECRET_HEADER]: secret },
    body,
    // The overlay never redirects. Following one could send the payload and secret off this machine.
    redirect: "error",
  });
  const answer = await res.text();
  return res.ok && EVENTS_WITH_ANSWERS.has(event) ? answer : "";
}

try {
  const answer = await forward();
  if (answer) process.stdout.write(answer);
} catch {
  // Unreachable overlay, bad input: stay silent so Claude Code carries on as normal.
}
process.exitCode = 0;
