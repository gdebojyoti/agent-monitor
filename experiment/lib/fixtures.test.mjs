import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFixtures, missingEvents } from "./fixtures.mjs";

const options = { homeDir: "C:\\Users\\deb", replacements: [] };

const record = (payload) => ({ receivedAt: "2026-12-11T10:00:00.000Z", payload });

test("builds one fixture per event, from the first payload seen", () => {
  const fixtures = buildFixtures(
    [
      record({ hook_event_name: "UserPromptSubmit", prompt: "first" }),
      record({ hook_event_name: "Stop", stop_hook_active: false }),
      record({ hook_event_name: "UserPromptSubmit", prompt: "second" }),
    ],
    options,
  );

  assert.deepEqual(fixtures, [
    { name: "UserPromptSubmit", payload: { hook_event_name: "UserPromptSubmit", prompt: "first" } },
    { name: "Stop", payload: { hook_event_name: "Stop", stop_hook_active: false } },
  ]);
});

test("names variants so each interesting shape of an event gets its own fixture", () => {
  const names = buildFixtures(
    [
      record({ hook_event_name: "SessionStart", source: "startup" }),
      record({ hook_event_name: "SessionStart", source: "clear" }),
      record({ hook_event_name: "SessionEnd", reason: "clear" }),
      record({ hook_event_name: "SessionEnd", reason: "other" }),
      record({ hook_event_name: "Notification", notification_type: "permission_prompt" }),
      record({ hook_event_name: "PreToolUse", tool_name: "Bash" }),
      record({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion" }),
      record({ hook_event_name: "PreToolUse", tool_name: "Read", agent_id: "a1", agent_type: "Explore" }),
      record({ hook_event_name: "PermissionRequest", tool_name: "Bash" }),
      record({ hook_event_name: "PostToolUse", tool_name: "Bash" }),
      record({ hook_event_name: "PostToolUseFailure", tool_name: "Bash" }),
      record({ hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "my-plugin:reviewer" }),
      record({ hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "Explore" }),
    ],
    options,
  ).map((f) => f.name);

  assert.deepEqual(names, [
    "SessionStart-startup",
    "SessionStart-clear",
    "SessionEnd-clear",
    "SessionEnd-other",
    "Notification-permission_prompt",
    "PreToolUse-Bash",
    "PreToolUse-AskUserQuestion",
    "PreToolUse-Read-subagent",
    "PermissionRequest-Bash",
    "PostToolUse-Bash",
    "PostToolUseFailure-Bash",
    "SubagentStart-my-plugin-reviewer",
    "SubagentStop-Explore",
  ]);
});

test("replaces the home directory in any slash style or case", () => {
  const [{ payload }] = buildFixtures(
    [
      record({
        hook_event_name: "SessionStart",
        transcript_path: "C:\\Users\\deb\\.claude\\projects\\x\\abc.jsonl",
        scratchpad_dir: "c:/users/deb/AppData/Local/Temp/s",
        tool_input: { command: "cat /c/Users/deb/notes.txt" },
      }),
    ],
    options,
  );

  assert.equal(payload.transcript_path, "C:\\Users\\user\\.claude\\projects\\x\\abc.jsonl");
  assert.equal(payload.scratchpad_dir, "C:/Users/user/AppData/Local/Temp/s");
  assert.equal(payload.tool_input.command, "cat /c/Users/user/notes.txt");
});

test("replaces configured project roots, and other users' home folders", () => {
  const [{ payload }] = buildFixtures(
    [
      record({
        hook_event_name: "SessionStart",
        cwd: "d:\\Work\\agent-monitor-scratch",
        other: "E:\\Users\\someone\\file.txt",
      }),
    ],
    { ...options, replacements: [{ from: "D:\\Work", to: "C:\\work" }] },
  );

  assert.equal(payload.cwd, "C:\\work\\agent-monitor-scratch");
  assert.equal(payload.other, "E:\\Users\\user\\file.txt");
});

test("replaces emails and redacts secret-like values, however deeply nested", () => {
  const [{ payload }] = buildFixtures(
    [
      record({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: {
          command: "git config user.email someone.real@gmail.com && curl -H 'x-api-key: sk-ant-api03-abcDEF123_xyz' x",
          env: { API_KEY: "abc", GITHUB_TOKEN: "ghp_123", password: "hunter2", note: "keep me" },
        },
      }),
    ],
    options,
  );

  assert.equal(
    payload.tool_input.command,
    "git config user.email user@example.com && curl -H 'x-api-key: [REDACTED]' x",
  );
  assert.deepEqual(payload.tool_input.env, {
    API_KEY: "[REDACTED]",
    GITHUB_TOKEN: "[REDACTED]",
    password: "[REDACTED]",
    note: "keep me",
  });
});

test("doesn't mangle the tool-use and token-count fields Claude Code sends", () => {
  const [{ payload }] = buildFixtures(
    [record({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "toolu_01ABC", duration_ms: 12 })],
    options,
  );

  assert.equal(payload.tool_use_id, "toolu_01ABC");
  assert.equal(payload.duration_ms, 12);
});

test("reports which events in the hook contract haven't been captured yet", () => {
  const records = [
    record({ hook_event_name: "SessionStart", source: "startup" }),
    record({ hook_event_name: "PreToolUse", tool_name: "Bash" }),
    record({ hook_event_name: "SessionEnd", reason: "other" }),
  ];

  assert.deepEqual(missingEvents(records), [
    "UserPromptSubmit",
    "PermissionRequest",
    "PostToolUse",
    "PostToolUseFailure",
    "SubagentStart",
    "SubagentStop",
    "Notification",
    "Stop",
    "SessionEnd (reason: clear)",
    "PreToolUse (AskUserQuestion)",
  ]);
});

test("reports nothing missing once every contract event has been captured", () => {
  const records = [
    "SessionStart",
    "UserPromptSubmit",
    "PermissionRequest",
    "PostToolUse",
    "PostToolUseFailure",
    "SubagentStart",
    "SubagentStop",
    "Notification",
    "Stop",
  ].map((hook_event_name) => record({ hook_event_name }));
  records.push(
    record({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion" }),
    record({ hook_event_name: "SessionEnd", reason: "clear" }),
  );

  assert.deepEqual(missingEvents(records), []);
});

const question = (text, multiSelect) => ({
  question: text,
  header: "H",
  options: [{ label: "A", description: "" }],
  multiSelect,
});

test("keeps separate fixtures for single-select, multi-select and multi-question AskUserQuestion calls", () => {
  const ask = (questions) => record({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: { questions } });
  const names = buildFixtures(
    [
      ask([question("One?", false)]),
      ask([question("Two?", false)]),
      ask([question("Many?", true)]),
      ask([question("Sizes?", true), question("Shipping?", false)]),
    ],
    options,
  ).map((f) => f.name);

  assert.deepEqual(names, [
    "PreToolUse-AskUserQuestion",
    "PreToolUse-AskUserQuestion-multiselect",
    "PreToolUse-AskUserQuestion-multiselect-2-questions",
  ]);
});

test("keeps a separate fixture for a PermissionRequest that carries permission suggestions", () => {
  const names = buildFixtures(
    [
      record({ hook_event_name: "PermissionRequest", tool_name: "Bash" }),
      record({ hook_event_name: "PermissionRequest", tool_name: "Bash", permission_suggestions: [] }),
      record({
        hook_event_name: "PermissionRequest",
        tool_name: "Bash",
        permission_suggestions: [{ type: "addRules", behavior: "allow", destination: "localSettings" }],
      }),
    ],
    options,
  ).map((f) => f.name);

  assert.deepEqual(names, ["PermissionRequest-Bash", "PermissionRequest-Bash-suggestions"]);
});

test("rewrites a replaced path in Claude Code's encoded project folder names too", () => {
  const [{ payload }] = buildFixtures(
    [
      record({
        hook_event_name: "SessionStart",
        transcript_path: "C:\\Users\\deb\\.claude\\projects\\d--Work-agent-monitor\\abc.jsonl",
      }),
    ],
    { ...options, replacements: [{ from: "D:\\Work", to: "C:\\work" }] },
  );

  assert.equal(payload.transcript_path, "C:\\Users\\user\\.claude\\projects\\C--work-agent-monitor\\abc.jsonl");
});

test("leaves an empty variant out of the name", () => {
  const names = buildFixtures(
    [record({ hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "" })],
    options,
  ).map((f) => f.name);

  assert.deepEqual(names, ["SubagentStop"]);
});

test("replaces the user name where it stands alone, as in ls -l output", () => {
  const [{ payload }] = buildFixtures(
    [record({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_response: { stdout: "-rw-r--r-- 1 deb 197609 12 Dec 11 x.txt\ndebug.log" } })],
    { ...options, userName: "deb" },
  );

  assert.equal(payload.tool_response.stdout, "-rw-r--r-- 1 user 197609 12 Dec 11 x.txt\ndebug.log");
});

test("rewrites encoded project folder names in prose too", () => {
  const [{ payload }] = buildFixtures(
    [record({ hook_event_name: "Stop", last_assistant_message: "folder names (`d--Work-…`) and d--Work-agent-monitor" })],
    { ...options, replacements: [{ from: "D:\\Work", to: "C:\\work" }] },
  );

  assert.equal(payload.last_assistant_message, "folder names (`C--work-…`) and C--work-agent-monitor");
});
