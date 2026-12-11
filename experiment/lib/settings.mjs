// Adds and removes the experiment's user-level, log-only hook in a Claude Code
// settings object. Pure: takes a settings object, returns a new one.

/** The spec's hook contract, plus two reporting-only events that may help answer question f. */
export const LOGGED_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PermissionDenied",
  "PostToolUse",
  "PostToolUseFailure",
  "SubagentStart",
  "SubagentStop",
  "Notification",
  "Stop",
  "StopFailure",
  "SessionEnd",
];

/** Extra argument that marks our hook, so removal never touches the user's own hooks. */
const MARKER = "--agent-monitor-experiment";

const isOurs = (hook) => Array.isArray(hook.args) && hook.args.includes(MARKER);

/**
 * @param {object} settings
 * @param {{ script: string }} options absolute path to log-event.mjs
 */
export function addLoggingHook(settings, { script }) {
  const hooks = { ...removeLoggingHook(settings).hooks };
  for (const event of LOGGED_EVENTS) {
    hooks[event] = [
      ...(hooks[event] ?? []),
      { hooks: [{ type: "command", command: "node", args: [script, MARKER], timeout: 5 }] },
    ];
  }
  return { ...settings, hooks };
}

export function removeLoggingHook(settings) {
  if (!settings.hooks) return settings;

  const hooks = {};
  for (const [event, groups] of Object.entries(settings.hooks)) {
    const kept = groups
      .map((group) => ({ ...group, hooks: group.hooks.filter((hook) => !isOurs(hook)) }))
      .filter((group, i) => group.hooks.length > 0 || groups[i].hooks.length === 0);
    if (kept.length > 0) hooks[event] = kept;
  }

  const { hooks: _dropped, ...rest } = settings;
  return Object.keys(hooks).length > 0 || Object.keys(settings.hooks).length === 0
    ? { ...rest, hooks }
    : rest;
}
