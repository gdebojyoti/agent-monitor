// Turns recorded hook events into test fixtures: one per event and variant,
// with personal paths, emails and secret-like values removed.

const TOOL_EVENTS = ["PreToolUse", "PermissionRequest", "PostToolUse", "PostToolUseFailure"];

/** The field that tells an event's interesting shapes apart, per event. */
const VARIANT_FIELD = {
  SessionStart: "source",
  SessionEnd: "reason",
  Notification: "notification_type",
  SubagentStart: "agent_type",
  SubagentStop: "agent_type",
};

const safeForFilename = (value) => String(value).replace(/[^A-Za-z0-9_-]+/g, "-");

function fixtureName(payload) {
  const event = payload.hook_event_name;
  const parts = [event];
  if (TOOL_EVENTS.includes(event)) {
    parts.push(payload.tool_name);
    if (payload.agent_id) parts.push("subagent");
    if (payload.permission_suggestions?.length) parts.push("suggestions");
    const questions = payload.tool_name === "AskUserQuestion" ? payload.tool_input?.questions ?? [] : [];
    if (questions.some((q) => q.multiSelect)) parts.push("multiselect");
    if (questions.length > 1) parts.push(`${questions.length}-questions`);
  } else if (VARIANT_FIELD[event] && payload[VARIANT_FIELD[event]]) {
    parts.push(payload[VARIANT_FIELD[event]]);
  }
  return parts.map(safeForFilename).join("-");
}

const HOME_PLACEHOLDER = "C:\\Users\\user";
const REDACTED = "[REDACTED]";

const SECRET_KEY = /secret|token|passw|api[_-]?key|authorization|cookie|credential/i;
const SECRET_VALUES = [
  /sk-ant-[A-Za-z0-9_-]+/g,
  /\bgh[pousr]_[A-Za-z0-9]+/g,
  /\bgithub_pat_[A-Za-z0-9_]+/g,
  /\bxox[abprs]-[A-Za-z0-9-]+/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(Bearer\s+)[^\s"']+/gi,
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Any other user's home folder, e.g. E:\Users\someone or /c/Users/someone. */
const ANY_HOME = /((?:\b[A-Za-z]:|\/[A-Za-z])[\\/]+Users[\\/]+)[^\\/\s"'`]+/gi;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Matches a Windows path however it is written: C:\a\b, c:/a/b or /c/a/b (Git Bash),
 * and rewrites it to `to` in the same slash style.
 */
function replacePath(text, from, to) {
  const [drive, ...segments] = from.split(/[\\/]+/).filter(Boolean);
  const letter = drive.replace(":", "");
  const rest = segments.map(escapeRegex).join("[\\\\/]+");
  const pattern = new RegExp(`(?:\\b${letter}:|/${letter})[\\\\/]+${rest}(?![^\\\\/\\s"'\`])`, "gi");

  const [toDrive, ...toSegments] = to.split(/[\\/]+/).filter(Boolean);
  const replaced = text.replace(pattern, (match) => {
    if (match.startsWith("/")) return `/${toDrive.replace(":", "").toLowerCase()}/${toSegments.join("/")}`;
    const separator = match.includes("/") ? "/" : "\\";
    return [toDrive, ...toSegments].join(separator);
  });

  // Claude Code names project folders after the path with every non-alphanumeric
  // character turned into "-", e.g. d:\Work\agent-monitor → d--Work-agent-monitor.
  const encoded = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(encodeProjectPath(from))}(?=-|[\\\\/]|$)`, "gi");
  return replaced.replace(encoded, encodeProjectPath(to));
}

const encodeProjectPath = (p) => p.replace(/[^A-Za-z0-9]/g, "-");

function sanitizeString(text, { homeDir, replacements, userName }) {
  let result = replacePath(text, homeDir, HOME_PLACEHOLDER);
  for (const { from, to } of replacements) result = replacePath(result, from, to);
  result = result.replace(ANY_HOME, "$1user");
  if (userName) result = result.replace(new RegExp(`(?<![\\w.-])${escapeRegex(userName)}(?![\\w.-])`, "g"), "user");
  result = result.replace(EMAIL, "user@example.com");
  for (const pattern of SECRET_VALUES) {
    result = result.replace(pattern, (match, prefix) => (typeof prefix === "string" ? prefix : "") + REDACTED);
  }
  return result;
}

function sanitize(value, options, key = "") {
  if (typeof value === "string") {
    return SECRET_KEY.test(key) ? REDACTED : sanitizeString(value, options);
  }
  if (Array.isArray(value)) return value.map((item) => sanitize(item, options));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitize(v, options, k)]));
  }
  return value;
}

/**
 * @param {{ receivedAt: string, payload: object }[]} records lines of events.jsonl
 * @param {{ homeDir: string, replacements: { from: string, to: string }[], userName?: string }} options
 * @returns {{ name: string, payload: object }[]}
 */
export function buildFixtures(records, options) {
  const fixtures = new Map();
  for (const { payload } of records) {
    const name = fixtureName(payload);
    if (!fixtures.has(name)) fixtures.set(name, { name, payload: sanitize(payload, options) });
  }
  return [...fixtures.values()];
}

const CONTRACT_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PostToolUseFailure",
  "SubagentStart",
  "SubagentStop",
  "Notification",
  "Stop",
  "SessionEnd",
];

/** Specific shapes the experiment must capture, beyond each event at least once. */
const REQUIRED_VARIANTS = [
  { label: "SessionEnd (reason: clear)", matches: (p) => p.hook_event_name === "SessionEnd" && p.reason === "clear" },
  {
    label: "PreToolUse (AskUserQuestion)",
    matches: (p) => p.hook_event_name === "PreToolUse" && p.tool_name === "AskUserQuestion",
  },
];

/**
 * Lists the hook-contract events and required variants not yet seen in the records.
 * @param {{ payload: object }[]} records
 * @returns {string[]}
 */
export function missingEvents(records) {
  const payloads = records.map((r) => r.payload);
  const seen = new Set(payloads.map((p) => p.hook_event_name));
  return [
    ...CONTRACT_EVENTS.filter((event) => !seen.has(event)),
    ...REQUIRED_VARIANTS.filter((v) => !payloads.some(v.matches)).map((v) => v.label),
  ];
}
