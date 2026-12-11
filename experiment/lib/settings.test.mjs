import { test } from "node:test";
import assert from "node:assert/strict";
import { addLoggingHook, removeLoggingHook, LOGGED_EVENTS } from "./settings.mjs";

const SCRIPT = "D:/Work/agent-monitor/experiment/log-event.mjs";

test("adds an exec-form node logging hook for every logged event", () => {
  const settings = addLoggingHook({}, { script: SCRIPT });

  for (const event of LOGGED_EVENTS) {
    const groups = settings.hooks[event];
    assert.equal(groups.length, 1, event);
    const [hook] = groups[0].hooks;
    assert.equal(hook.type, "command");
    assert.equal(hook.command, "node");
    assert.equal(hook.args[0], SCRIPT);
  }
});

test("logs every event in the spec's hook contract", () => {
  for (const event of [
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
  ]) {
    assert.ok(LOGGED_EVENTS.includes(event), event);
  }
});

const USER_SETTINGS = {
  model: "opus[1m]",
  hooks: {
    Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }],
  },
};

test("keeps the user's other settings and hooks", () => {
  const settings = addLoggingHook(USER_SETTINGS, { script: SCRIPT });

  assert.equal(settings.model, "opus[1m]");
  assert.deepEqual(settings.hooks.Stop[0], USER_SETTINGS.hooks.Stop[0]);
  assert.equal(settings.hooks.Stop.length, 2);
});

test("adding twice doesn't register the logging hook twice", () => {
  const once = addLoggingHook(USER_SETTINGS, { script: SCRIPT });
  const twice = addLoggingHook(once, { script: SCRIPT });

  assert.deepEqual(twice, once);
});

test("removing restores the settings exactly as they were", () => {
  for (const original of [{}, USER_SETTINGS, { model: "x" }]) {
    const restored = removeLoggingHook(addLoggingHook(original, { script: SCRIPT }));
    assert.deepEqual(restored, original);
  }
});

test("removing leaves settings without the logging hook untouched", () => {
  assert.deepEqual(removeLoggingHook(USER_SETTINGS), USER_SETTINGS);
});
