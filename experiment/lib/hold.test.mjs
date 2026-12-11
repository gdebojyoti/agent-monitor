import { test } from "node:test";
import assert from "node:assert/strict";
import { planResponse } from "./hold.mjs";

const config = { mode: "fallthrough", holdSeconds: 20, questionHoldSeconds: 40 };

const permissionRequest = {
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "echo hi > out.txt" },
};

test("reporting-only events get an immediate empty 200", () => {
  const plan = planResponse({ payload: { hook_event_name: "Stop" } }, config);

  assert.deepEqual(plan, { holdMs: 0, status: 200, body: "" });
});

test("a PermissionRequest is Held, then Falls through with an empty 200", () => {
  const plan = planResponse({ payload: permissionRequest }, config);

  assert.deepEqual(plan, { holdMs: 20_000, status: 200, body: "" });
});

test("in allow mode, a PermissionRequest is answered with an allow decision after the Hold", () => {
  const plan = planResponse({ payload: permissionRequest }, { ...config, mode: "allow" });

  assert.equal(plan.holdMs, 20_000);
  assert.equal(plan.status, 200);
  assert.deepEqual(JSON.parse(plan.body), {
    hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
  });
});

test("in deny mode, a PermissionRequest is answered with a deny decision after the Hold", () => {
  const plan = planResponse({ payload: permissionRequest }, { ...config, mode: "deny" });

  assert.deepEqual(JSON.parse(plan.body), {
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: { behavior: "deny", message: "Denied by the Agent Monitor experiment hold server" },
    },
  });
});

const askUserQuestion = {
  hook_event_name: "PreToolUse",
  tool_name: "AskUserQuestion",
  tool_input: {
    questions: [
      {
        question: "Which colour?",
        header: "Colour",
        options: [
          { label: "Red", description: "Warm" },
          { label: "Blue", description: "Cool" },
        ],
        multiSelect: false,
      },
      {
        question: "Which sizes?",
        header: "Sizes",
        options: [
          { label: "Small", description: "S" },
          { label: "Large", description: "L" },
        ],
        multiSelect: true,
      },
    ],
  },
};

test("an AskUserQuestion PreToolUse is Held for the question Hold, then Falls through", () => {
  const plan = planResponse({ payload: askUserQuestion }, config);

  assert.deepEqual(plan, { holdMs: 40_000, status: 200, body: "" });
});

test("in allow mode, a question is answered with the first option of each sub-question", () => {
  const plan = planResponse({ payload: askUserQuestion }, { ...config, mode: "allow" });

  assert.deepEqual(JSON.parse(plan.body), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput: {
        questions: askUserQuestion.tool_input.questions,
        answers: { "Which colour?": "Red", "Which sizes?": "Small" },
      },
    },
  });
});

test("in deny mode, a question is denied", () => {
  const plan = planResponse({ payload: askUserQuestion }, { ...config, mode: "deny" });

  assert.deepEqual(JSON.parse(plan.body), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "Denied by the Agent Monitor experiment hold server",
    },
  });
});

test("PreToolUse for any other tool returns straight away", () => {
  const plan = planResponse(
    { payload: { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } } },
    { ...config, mode: "allow" },
  );

  assert.deepEqual(plan, { holdMs: 0, status: 200, body: "" });
});

test("with a secret configured, a request without the right secret header gets an immediate 401", () => {
  const secured = { ...config, secret: "s3cret" };

  for (const headers of [{}, { "x-agent-monitor-secret": "" }, { "x-agent-monitor-secret": "wrong" }]) {
    assert.deepEqual(planResponse({ payload: permissionRequest, headers }, secured), {
      holdMs: 0,
      status: 401,
      body: "",
    });
  }
  const allowed = planResponse(
    { payload: permissionRequest, headers: { "x-agent-monitor-secret": "s3cret" } },
    secured,
  );
  assert.equal(allowed.holdMs, 20_000);
});
