// Decides how the scratch project's Hold server answers each hook request.
// Pure: returns { holdMs, status, body }; the server does the waiting.

export const SECRET_HEADER = "x-agent-monitor-secret";

const DENY_MESSAGE = "Denied by the Agent Monitor experiment hold server";

const json = (value) => JSON.stringify(value);

function permissionDecision(mode) {
  if (mode === "allow") {
    return json({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
  }
  if (mode === "deny") {
    return json({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "deny", message: DENY_MESSAGE },
      },
    });
  }
  return "";
}

function questionDecision(mode, toolInput) {
  if (mode === "allow") {
    const answers = Object.fromEntries(
      toolInput.questions.map((q) => [q.question, q.options[0].label]),
    );
    return json({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { questions: toolInput.questions, answers },
      },
    });
  }
  if (mode === "deny") {
    return json({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: DENY_MESSAGE,
      },
    });
  }
  return "";
}

/**
 * @param {{ payload: object, headers?: Record<string, string | undefined> }} request
 *   headers use Node's lower-cased names
 * @param {{ mode: "fallthrough" | "allow" | "deny", holdSeconds: number, questionHoldSeconds: number, secret?: string }} config
 */
export function planResponse({ payload, headers = {} }, config) {
  if (config.secret && headers[SECRET_HEADER] !== config.secret) {
    return { holdMs: 0, status: 401, body: "" };
  }
  if (payload.hook_event_name === "PreToolUse" && payload.tool_name === "AskUserQuestion") {
    return {
      holdMs: config.questionHoldSeconds * 1000,
      status: 200,
      body: questionDecision(config.mode, payload.tool_input),
    };
  }
  if (payload.hook_event_name === "PermissionRequest") {
    return { holdMs: config.holdSeconds * 1000, status: 200, body: permissionDecision(config.mode) };
  }
  return { holdMs: 0, status: 200, body: "" };
}
