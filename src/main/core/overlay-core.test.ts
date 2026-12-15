import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEFT_OUT_MARK,
  LEFT_OUT_MARK_STAND_IN,
  type SessionCardSnapshot,
  type PermissionHold,
  type QuestionHold,
} from "../../shared/session-card";
import {
  SESSION_CARD_PALETTE,
  createOverlayCore,
  HOLD_MS,
  SECRET_HEADER,
  type DebugEntry,
  type OverlayCore,
  type VsCodeOpener,
} from "./overlay-core";

const SECRET = "test-secret";
const fixturesDir = path.resolve(__dirname, "../../../test/fixtures/hooks");

type Payload = Record<string, unknown>;

function fixture(name: string, overrides: Payload = {}): Payload {
  const raw = JSON.parse(fs.readFileSync(path.join(fixturesDir, `${name}.json`), "utf8")) as Payload;
  return { ...raw, ...overrides };
}

/** What the core asked the opener to do, in order, as "window <cwd>" or "link <url>". */
let opened: string[];
/** The opener's calls that fail, after recording that they were asked for. */
let failingCalls: Set<"window" | "link">;
/** Settles when the opener's window call finishes. Already settled unless a test holds it back. */
let windowFinished: Promise<void>;

/** An opener that records what it's asked to do instead of launching VS Code. */
const opener: VsCodeOpener = {
  async openWindow(cwd) {
    opened.push(`window ${cwd}`);
    await windowFinished;
    if (failingCalls.has("window")) throw new Error("code exited with 1");
  },
  async openSessionLink(url) {
    opened.push(`link ${url}`);
    if (failingCalls.has("link")) throw new Error("no handler for the link");
  },
};

let core: OverlayCore;
let baseUrl: string;

beforeEach(async () => {
  opened = [];
  failingCalls = new Set();
  windowFinished = Promise.resolve();
  core = createOverlayCore({ secret: SECRET, opener });
  const port = await core.listen(0);
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  await core.close();
});

async function post(
  payload: Payload | string,
  options: { secret?: string | undefined; pathname?: string; method?: string } = {},
) {
  const secret = "secret" in options ? options.secret : SECRET;
  const event = typeof payload === "string" ? "Unknown" : String(payload.hook_event_name);
  const { pathname = `/hooks/${event}`, method = "POST" } = options;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (secret !== undefined) headers[SECRET_HEADER] = secret;
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const res = await fetch(baseUrl + pathname, { method, headers, body: method === "GET" ? undefined : body });
  return { status: res.status, body: await res.text() };
}

/** The next snapshot the core publishes. */
function nextSnapshot() {
  return new Promise<SessionCardSnapshot>((resolve) => {
    const unsubscribe = core.subscribe((snapshot) => {
      unsubscribe();
      resolve(snapshot);
    });
  });
}

/**
 * Posts an event that may Hold, as the hook script does, and returns once the overlay has applied
 * it. `response` settles when the overlay answers, which for a Hold is when the Hold ends.
 */
async function hold(payload: Payload) {
  const applied = nextSnapshot();
  const response = post(payload);
  // Closing the core at the end of a test cuts off any request still Held.
  response.catch(() => {});
  // A request that fails before it's applied mustn't leave the test waiting for a snapshot.
  await Promise.race([applied, response]);
  return { response };
}

/** Whether a request is still unanswered after a short wait. */
async function stillWaiting(response: Promise<unknown>) {
  const waited = new Promise((resolve) => setTimeout(resolve, 50, "waiting"));
  return (await Promise.race([response.then(() => "answered", () => "failed"), waited])) === "waiting";
}

describe("overlay core", () => {
  it("creates an Idle Session Card labelled with the folder name on SessionStart", async () => {
    const res = await post(fixture("SessionStart-startup"));

    expect(res).toEqual({ status: 200, body: "" });
    expect(core.getSessionCards()).toEqual([
      {
        sessionId: "95364cf8-80ba-42fc-84ba-670d5c5be3f3",
        label: { folder: "agent-monitor", prompt: null },
        colour: expect.any(String),
        state: "idle",
        steps: [],
        holds: [],
      },
    ] satisfies SessionCardSnapshot);
  });

  it("moves a Session Card through Idle → Working → Idle → Ended as its Session is used", async () => {
    const session = { session_id: "session-a" };
    const states: string[] = [];
    const record = () => states.push(core.getSessionCards().map((b) => b.state).join());

    await post(fixture("SessionStart-startup", session));
    record();
    await post(fixture("UserPromptSubmit", session));
    record();
    await post(fixture("Stop", session));
    record();
    await post(fixture("SessionEnd-other", session));
    record();

    expect(states).toEqual(["idle", "working", "idle", "ended"]);
  });

  const allFixtures = fs
    .readdirSync(fixturesDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""));

  // A SubagentStop for an unknown Session can't have had its SubagentStart seen, and a
  // SessionEnd for an unknown Session has nothing left to show, so both are ignored (below).
  const fixturesThatCreateASessionCard = allFixtures.filter(
    (name) => !name.startsWith("SubagentStop") && !name.startsWith("SessionEnd"),
  );

  it.each(["SessionEnd-other", "SessionEnd-clear"])(
    "creates no Session Card for a Session first seen on its %s",
    async (name) => {
      // The VS Code extension ends a Session that was opened but never prompted,
      // and the overlay sees nothing from it before that.
      const res = await post(fixture(name, { session_id: "never-used" }));

      expect(res).toEqual({ status: 200, body: "" });
      expect(core.getSessionCards()).toEqual([]);
    },
  );

  it.each(fixturesThatCreateASessionCard)("creates a Session Card for an unknown Session on %s", async (name) => {
    await hold(fixture(name, { session_id: "unknown-session" }));

    expect(core.getSessionCards().map((b) => b.sessionId)).toEqual(["unknown-session"]);
  });

  it("shows a Session Card first seen on a tool call as Working", async () => {
    await post(fixture("PostToolUse-Read", { session_id: "one" }));
    await post(fixture("PostToolUseFailure-Bash", { session_id: "two" }));

    expect(core.getSessionCards().map((b) => b.state)).toEqual(["working", "working"]);
  });

  describe("Subagents", () => {
    const session = { session_id: "parent" };

    it("ignores the SubagentStop that follows every Stop, which has no SubagentStart", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("Stop", session));
      const res = await post(fixture("SubagentStop", session));

      expect(res).toEqual({ status: 200, body: "" });
      expect(core.getSessionCards().map((b) => b.state)).toEqual(["idle"]);
    });

    it("creates no Session Card for a SubagentStop whose SubagentStart wasn't seen", async () => {
      await post(fixture("SubagentStop", session));
      await post(fixture("SubagentStop-general-purpose", session));

      expect(core.getSessionCards()).toEqual([]);
    });

    it("keeps a Subagent's events on its parent Session's Card", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("SubagentStart-general-purpose", session));
      await post(fixture("PostToolUse-PowerShell-subagent", session));
      await post(fixture("SubagentStop-general-purpose", session));

      expect(core.getSessionCards().map((b) => [b.sessionId, b.state])).toEqual([["parent", "working"]]);
    });

    it("records a background Subagent's start, tool calls and stop as Steps on its parent's Session Card", async () => {
      // A background Agent call finishes as soon as its Subagent has started.
      await post(fixture("SessionStart-startup", session));
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("SubagentStart-general-purpose", session));
      await post(fixture("PostToolUse-Agent", session));
      await post(fixture("PostToolUse-PowerShell-subagent", session));
      await post(fixture("SubagentStop-general-purpose", session));

      const subagent = { id: "afe02f9258efa7165", type: "general-purpose" };
      const [card, ...others] = core.getSessionCards();
      expect(others).toEqual([]);
      expect(card!.steps.map(({ id: _, ...step }) => step)).toEqual([
        // The Agent call that launched the Subagent is shown on its start Step, not as a Step of its own.
        { kind: "subagent-start", revision: 2, name: "general-purpose", summary: "Check npm version", outcome: "succeeded", subagent },
        { kind: "tool", revision: 1, name: "PowerShell", summary: "npm --version", outcome: "succeeded", subagent },
        {
          kind: "subagent-stop",
          revision: 1,
          name: "general-purpose",
          summary: "`npm --version` printed **11.12.1**.",
          outcome: "succeeded",
          subagent,
        },
      ]);
      const [start, , stop] = card!.steps;
      const agentCall = fixture("PostToolUse-Agent");
      expect(core.getStepDetails("parent", start!.id)).toEqual({
        input: agentCall.tool_input,
        result: agentCall.tool_response,
      });
      expect(core.getStepDetails("parent", stop!.id)).toEqual({
        input: null,
        result: "`npm --version` printed **11.12.1**.",
      });
    });

    it("shows a foreground Subagent's Agent call on its start Step, though the call finishes last", async () => {
      // Recorded from one foreground run: the Agent call finishes after its Subagent stops.
      const ofSubagent = { ...session, agent_id: "aa03f64560a9a650a" };
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("SubagentStart-general-purpose", ofSubagent));
      await post(fixture("PostToolUse-PowerShell-subagent", ofSubagent));
      await post(fixture("SubagentStop-general-purpose", ofSubagent));
      await post(fixture("PostToolUse-Agent-foreground", session));

      expect(core.getSessionCards()[0]?.steps.map((s) => [s.kind, s.name, s.summary])).toEqual([
        ["subagent-start", "general-purpose", "Run npm --version"],
        ["tool", "PowerShell", "npm --version"],
        ["subagent-stop", "general-purpose", "`npm --version` printed **11.12.1**."],
      ]);
      const start = core.getSessionCards()[0]!.steps[0]!;
      expect(core.getStepDetails("parent", start.id)?.result).toMatchObject({
        status: "completed",
        agentId: "aa03f64560a9a650a",
      });
    });

    it("marks a Step as revised when its details change, and only then", async () => {
      // The renderer receives a copy of every Step with each snapshot, so it can't tell from
      // the Step object whether an expanded Step's details need fetching again.
      await post(fixture("SubagentStart-general-purpose", session));
      await post(fixture("PostToolUse-Read", session));
      const revisions = () => core.getSessionCards()[0]!.steps.map((s) => s.revision);
      const before = revisions();

      await post(fixture("PostToolUse-Agent", session));
      await post(fixture("UserPromptSubmit", session));

      const after = revisions();
      expect(after[0]).toBeGreaterThan(before[0]!);
      expect(after[1]).toBe(before[1]);
    });

    it("records an Agent call as a Step of its own if its Subagent's start wasn't seen", async () => {
      // For example, when the overlay was started while the Subagent was running.
      await post(fixture("PostToolUse-Agent-foreground", session));

      expect(core.getSessionCards()[0]?.steps.map((s) => [s.kind, s.name, s.summary])).toEqual([
        ["tool", "Agent", "Run npm --version"],
      ]);
    });

    it("records no Step for the SubagentStop that follows every Stop", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("Stop", session));
      await post(fixture("SubagentStop", session));

      expect(core.getSessionCards()[0]?.steps).toEqual([]);
    });

    it("records a Subagent's second SubagentStop only once", async () => {
      await post(fixture("SubagentStart-general-purpose", session));
      await post(fixture("SubagentStop-general-purpose", session));
      await post(fixture("SubagentStop-general-purpose", session));

      expect(core.getSessionCards()[0]?.steps.map((s) => s.kind)).toEqual(["subagent-start", "subagent-stop"]);
    });
  });

  describe("Steps", () => {
    const session = { session_id: "stepping" };
    const steps = () => core.getSessionCards()[0]?.steps;

    it("records a succeeded Step for PostToolUse and shows the Session Card as Working", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("PostToolUse-PowerShell", session));

      expect(core.getSessionCards()[0]?.state).toBe("working");
      expect(steps()).toEqual([
        { id: expect.any(Number), revision: 1, kind: "tool", name: "PowerShell", summary: "npm --version", outcome: "succeeded", subagent: null },
      ]);
    });

    it("keeps Steps in the order their tools finished, each with its input and result", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("UserPromptSubmit", session));
      const toolCalls = ["PostToolUse-Read", "PostToolUse-Grep", "PostToolUseFailure-Bash", "PostToolUse-Skill"];
      for (const name of toolCalls) await post(fixture(name, session));

      expect(steps()?.map((s) => [s.name, s.outcome])).toEqual([
        ["Read", "succeeded"],
        ["Grep", "succeeded"],
        ["Bash", "failed"],
        ["Skill", "succeeded"],
      ]);
      const ids = steps()!.map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual([...ids].sort((a, b) => a - b));

      const skill = fixture("PostToolUse-Skill");
      expect(core.getStepDetails("stepping", ids[3]!)).toEqual({
        input: skill.tool_input,
        result: { success: true, commandName: "mattpocock-skills:pr" },
      });
    });

    it.each([
      ["PostToolUse-PowerShell", {}, "npm --version"],
      ["PostToolUse-Grep", {}, "PostToolUseFailure|SessionEnd|PreToolUse"],
      ["PostToolUse-Agent", {}, "Check npm version"],
      ["PostToolUse-Skill", {}, "mattpocock-skills:pr"],
      ["PostToolUse-AskUserQuestion", {}, "What is your favourite colour?"],
      // A file inside the Session's folder is shown relative to it.
      ["PostToolUse-Read", {}, "experiment\\scratch-README.md"],
      ["PostToolUse-Read", { tool_name: "Edit", tool_input: { file_path: "D:\\elsewhere\\a.ts" } }, "D:\\elsewhere\\a.ts"],
      ["PostToolUse-Read", { tool_name: "Write", cwd: "/home/dev/site", tool_input: { file_path: "/home/dev/site/src/a.ts" } }, "src/a.ts"],
      ["PostToolUse-Read", { tool_name: "NotebookEdit", tool_input: { notebook_path: "C:\\work\\agent-monitor\\n.ipynb" } }, "n.ipynb"],
      ["PostToolUse-Read", { tool_name: "Glob", tool_input: { pattern: "src/**/*.ts" } }, "src/**/*.ts"],
      ["PostToolUse-Read", { tool_name: "WebFetch", tool_input: { url: "https://example.com", prompt: "x" } }, "https://example.com"],
      ["PostToolUse-Read", { tool_name: "WebSearch", tool_input: { query: "electron focusable" } }, "electron focusable"],
      // Any other tool: the first text in its input.
      ["PostToolUse-Read", { tool_name: "mcp__db__query", tool_input: { limit: 5, sql: "select 1" } }, "select 1"],
      ["PostToolUse-Read", { tool_name: "mcp__db__ping", tool_input: { retries: 2 } }, ""],
      ["PostToolUse-Read", { tool_name: "Odd", tool_input: "not an object" }, ""],
    ])("summarises a %s Step in one line (%j)", async (name, overrides, summary) => {
      await post(fixture(name, { ...session, ...overrides }));

      expect(steps()?.[0]?.summary).toBe(summary);
    });

    it("keeps a long, multi-line command to one short line", async () => {
      await post(fixture("PostToolUse-Bash", { ...session, tool_input: { command: "git add .\n\ngit commit -m 'x'" } }));
      await post(fixture("PostToolUse-Bash", session));

      const [short, long] = steps()!.map((s) => s.summary);
      expect(short).toBe("git add . git commit -m 'x'");
      expect(long).toMatch(/^node -e 'const fs=require\("fs"\);.*…$/);
      expect(Array.from(long!).length).toBeLessThanOrEqual(120);
    });

    it("keeps each Session Card's last 200 Steps, dropping the oldest first", async () => {
      const run = (i: number, session_id = "stepping") =>
        post(fixture("PostToolUse-PowerShell", { session_id, tool_input: { command: `echo ${i}` } }));
      for (let i = 1; i <= 203; i++) await run(i);
      await run(1, "other-session");

      const [card, other] = core.getSessionCards();
      expect(card!.steps).toHaveLength(200);
      expect(card!.steps[0]?.summary).toBe("echo 4");
      expect(card!.steps.at(-1)?.summary).toBe("echo 203");
      expect(other!.steps.map((s) => s.summary)).toEqual(["echo 1"]);

      const firstKeptId = card!.steps[0]!.id;
      expect(core.getStepDetails("stepping", firstKeptId)?.input).toEqual({ command: "echo 4" });
      // The dropped Steps' details go too, so memory stays bounded.
      for (let id = firstKeptId - 3; id < firstKeptId; id++) {
        expect(core.getStepDetails("stepping", id)).toBeNull();
      }
    });

    describe("long text in details", () => {
      // Lines "line 00001" to "line 03000": 32,999 characters.
      const lines = Array.from({ length: 3000 }, (_, i) => `line ${String(i + 1).padStart(5, "0")}`);
      const longOutput = lines.join("\n");
      // The note, between the marks that set it apart from text that only reads like one.
      const M = LEFT_OUT_MARK;
      const GAP = new RegExp(`${M}\\n… ([\\d,]+) characters not shown …\\n${M}`);

      const detailsOf = async (overrides: Payload) => {
        await post(fixture("PostToolUse-Bash", { ...session, ...overrides }));
        const step = steps()!.at(-1)!;
        return core.getStepDetails("stepping", step.id)!;
      };

      it("keeps the first and last 500 characters of long text, cut at line breaks", async () => {
        const { result } = await detailsOf({ tool_response: { stdout: longOutput, stderr: "" } });
        const stdout = (result as { stdout: string }).stdout;

        const [head, tail] = stdout.split(GAP.exec(stdout)![0]);
        expect(head!.length).toBeLessThanOrEqual(500);
        expect(tail!.length).toBeLessThanOrEqual(500);
        expect(head!.length).toBeGreaterThan(400);
        expect(tail!.length).toBeGreaterThan(400);
        // Whole lines only, from the very start and to the very end.
        const headLines = head!.split("\n");
        const tailLines = tail!.split("\n");
        expect(headLines).toEqual(lines.slice(0, headLines.length));
        expect(tailLines).toEqual(lines.slice(-tailLines.length));
        // The gap counts exactly what was left out: the lines between, and their line breaks.
        const omitted = lines.slice(headLines.length, lines.length - tailLines.length);
        const omittedChars = omitted.join("\n").length + 2;
        expect(GAP.exec(stdout)![1]).toBe(omittedChars.toLocaleString("en-US"));
      });

      it("cuts one long line at 500 characters from each end", async () => {
        const line = "a".repeat(20_000) + "b".repeat(20_000);
        const { result } = await detailsOf({ tool_response: { stdout: line, stderr: "" } });

        expect((result as { stdout: string }).stdout).toBe(
          "a".repeat(500) + `${M}\n… 39,000 characters not shown …\n${M}` + "b".repeat(500),
        );
      });

      it("shortens long text anywhere in a Step's details", async () => {
        const shortened = expect.stringMatching(
          new RegExp(`^line 00001\\n[\\s\\S]*${M}\\n… [\\d,]+ characters not shown …\\n${M}[\\s\\S]*line 03000$`),
        );

        const { input } = await detailsOf({ tool_name: "Write", tool_input: { file_path: "a.txt", content: longOutput } });
        expect(input).toEqual({ file_path: "a.txt", content: shortened });

        const nested = await detailsOf({ tool_response: { content: [{ type: "text", text: longOutput }] } });
        expect(nested.result).toEqual({ content: [{ type: "text", text: shortened }] });

        await post(fixture("PostToolUseFailure-Bash", { ...session, error: longOutput }));
        expect(core.getStepDetails("stepping", steps()!.at(-1)!.id)?.result).toEqual(shortened);

        await post(fixture("SubagentStart-general-purpose", session));
        await post(fixture("SubagentStop-general-purpose", { ...session, last_assistant_message: longOutput }));
        expect(core.getStepDetails("stepping", steps()!.at(-1)!.id)?.result).toEqual(shortened);
      });

      it("cuts off nesting deeper than 100 levels, and still records the Step", async () => {
        const nested = (depth: number) => '{"a":'.repeat(depth) + '"leaf"' + "}".repeat(depth);
        for (const depth of [100, 101, 100_000]) {
          const body = JSON.stringify(fixture("PostToolUse-Bash", session)).replace(
            /"tool_response":\{[^}]*\}/,
            `"tool_response":${nested(depth)}`,
          );
          expect((await post(body)).status, `depth ${depth}`).toBe(200);
        }

        const depthOf = (value: unknown) => {
          let depth = 0;
          while (typeof value === "object" && value !== null) [value, depth] = [(value as { a: unknown }).a, depth + 1];
          return [depth, value];
        };
        const results = steps()!.map((s) => core.getStepDetails("stepping", s.id)!.result);
        expect(results.map(depthOf)).toEqual([
          [100, "leaf"],
          [100, `${M}… nested too deeply to show …${M}`],
          [100, `${M}… nested too deeply to show …${M}`],
        ]);
      });

      it.each(["Edit", "MultiEdit"])("leaves out the whole file before the change from %s's result", async (tool) => {
        // The fields of a recorded Edit result, with short values.
        const { result } = await detailsOf({
          tool_name: tool,
          tool_input: { file_path: "a.txt", old_string: "one", new_string: "two" },
          tool_response: {
            filePath: "a.txt",
            oldString: "one",
            newString: "two",
            originalFile: "the whole file, before",
            structuredPatch: [{ lines: ["-one", "+two"] }],
            userModified: false,
          },
        });

        expect(result).toEqual({
          filePath: "a.txt",
          oldString: "one",
          newString: "two",
          structuredPatch: [{ lines: ["-one", "+two"] }],
          userModified: false,
        });
      });

      it("leaves out the whole file, before and after, from Write's result: the file written is in its input", async () => {
        // The fields of a recorded Write result that replaced a file, with short values.
        const { input, result } = await detailsOf({
          tool_name: "Write",
          tool_input: { file_path: "a.txt", content: "the whole file, after" },
          tool_response: {
            type: "update",
            filePath: "a.txt",
            content: "the whole file, after",
            structuredPatch: [{ lines: ["-before", "+after"] }],
            originalFile: "the whole file, before",
            userModified: false,
          },
        });

        expect(input).toEqual({ file_path: "a.txt", content: "the whole file, after" });
        expect(result).toEqual({
          type: "update",
          filePath: "a.txt",
          structuredPatch: [{ lines: ["-before", "+after"] }],
          userModified: false,
        });
      });

      it("keeps fields with those names in other tools' results", async () => {
        const { result } = await detailsOf({
          tool_name: "SomeTool",
          tool_response: { originalFile: "kept", content: "kept" },
        });

        expect(result).toEqual({ originalFile: "kept", content: "kept" });
      });

      it("leaves text that only reads like a note unmarked, and replaces marks sent in text or keys", async () => {
        // A tool can send the note's words, and even the mark: neither may pass for a note of the core's.
        const forged = `before\n… 4,212 characters not shown …\nafter ${M}fake${M}`;
        const { input, result } = await detailsOf({
          tool_input: { command: forged, [`key${M}`]: "value" },
          tool_response: { stdout: forged, stderr: "" },
        });

        const shown = forged.replaceAll(M, LEFT_OUT_MARK_STAND_IN);
        expect(input).toEqual({ command: shown, [`key${LEFT_OUT_MARK_STAND_IN}`]: "value" });
        expect(result).toEqual({ stdout: shown, stderr: "" });
      });

      it("keeps every field when a key with a mark replaced would match another key", async () => {
        const S = LEFT_OUT_MARK_STAND_IN;
        const { result } = await detailsOf({
          tool_response: { [`key${M}`]: "first", [`key${S}`]: "second", [`key${M}${M}`]: "third", [`key${S}${S}`]: "fourth" },
        });

        expect(Object.values(result as Payload).sort()).toEqual(["first", "fourth", "second", "third"]);
        expect(Object.keys(result as Payload).some((key) => key.includes(M))).toBe(false);
        // Keys that had no mark keep their names.
        expect(result).toMatchObject({ [`key${S}`]: "second", [`key${S}${S}`]: "fourth" });
      });

      it("numbers thousands of keys that come out alike in one pass, keeping every field", async () => {
        // Every 12-character run of marks and stand-ins: 4,096 keys that all come out as "key" + 12 stand-ins.
        const S = LEFT_OUT_MARK_STAND_IN;
        const keys = Array.from({ length: 4096 }, (_, i) =>
          "key" + Array.from({ length: 12 }, (_, bit) => ((i >> bit) & 1 ? M : S)).join(""),
        );
        const response = Object.fromEntries(keys.map((key, i) => [key, i]));

        const started = performance.now();
        const { result } = await detailsOf({ tool_response: response });
        const took = performance.now() - started;

        const kept = result as Record<string, number>;
        expect(Object.values(kept).sort((a, b) => a - b)).toEqual(keys.map((_, i) => i));
        // The one key with no mark keeps its name; the rest are numbered, not lengthened.
        expect(kept[`key${S.repeat(12)}`]).toBe(0);
        expect(Math.max(...Object.keys(kept).map((key) => key.length))).toBeLessThanOrEqual("key".length + 12 + 4);
        // Lengthening each key until it was free took about 25 seconds for these.
        expect(took).toBeLessThan(2000);
      });

      it("keeps text of 1,000 characters or fewer whole", async () => {
        const text = "x".repeat(1000);
        const { result } = await detailsOf({ tool_response: { stdout: text, stderr: "" } });

        expect(result).toEqual({ stdout: text, stderr: "" });
      });
    });

    it("has no details for a Step or Session it doesn't know", async () => {
      await post(fixture("PostToolUse-Read", session));
      const [step] = steps()!;

      expect(core.getStepDetails("stepping", step!.id + 1)).toBeNull();
      expect(core.getStepDetails("someone-else", step!.id)).toBeNull();
    });

    it("records a failed Step for PostToolUseFailure, with its error as the result", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("PostToolUseFailure-Bash", session));

      expect(core.getSessionCards()[0]?.state).toBe("working");
      const [step] = steps()!;
      expect(step).toMatchObject({ kind: "tool", name: "Bash", summary: "exit 3", outcome: "failed" });
      expect(core.getStepDetails("stepping", step!.id)).toEqual({
        input: { command: "exit 3", description: "Exit with status 3 to trigger a tool failure" },
        result: "Exit code 3\n\n\n(Bash returned no output)",
      });
    });
  });

  it("keeps one Session Card per Session, in the order Sessions were first seen", async () => {
    await post(fixture("SessionStart-startup", { session_id: "first" }));
    await post(fixture("SessionStart-startup", { session_id: "second" }));
    await post(fixture("UserPromptSubmit", { session_id: "first" }));

    expect(core.getSessionCards().map((b) => [b.sessionId, b.state])).toEqual([
      ["first", "working"],
      ["second", "idle"],
    ]);
  });

  describe("label", () => {
    const session = { session_id: "labelled" };
    const prompt = (text: string) => post(fixture("UserPromptSubmit", { ...session, prompt: text }));
    const label = () => core.getSessionCards()[0]?.label;

    it("adds the start of the first prompt, without IDE context, to the folder name", async () => {
      await post(fixture("SessionStart-startup", session));
      // The recorded prompt starts with an <ide_opened_file> block, then the user's text.
      await post(fixture("UserPromptSubmit", session));

      expect(label()).toEqual({ folder: "agent-monitor", prompt: "push the branch and open a PR Will I be…" });
    });

    it("keeps a short first prompt whole", async () => {
      await post(fixture("SessionStart-startup", session));
      await prompt("fix the tests");

      expect(label()).toEqual({ folder: "agent-monitor", prompt: "fix the tests" });
    });

    it("keeps the first prompt when later prompts arrive", async () => {
      await post(fixture("SessionStart-startup", session));
      await prompt("first prompt");
      await post(fixture("Stop", session));
      await prompt("second prompt");

      expect(label()?.prompt).toBe("first prompt");
    });

    it("waits for a prompt with text of its own if the first one is only IDE context", async () => {
      await post(fixture("SessionStart-startup", session));
      await prompt("<ide_selection>const a = 1;</ide_selection>\n  ");
      await prompt("rename a to b");

      expect(label()?.prompt).toBe("rename a to b");
    });

    it("adds the first prompt of a Session started by /clear", async () => {
      await post(fixture("SessionStart-clear", session));
      await prompt("start again");

      expect(label()?.prompt).toBe("start again");
    });

    it.each(["resume", "compact"])(
      "shows the folder name only for a Session Card first seen on a %s SessionStart",
      async (source) => {
        await post(fixture("SessionStart-resume", { ...session, source }));
        await prompt("a prompt after earlier ones");

        expect(label()?.prompt).toBeNull();
      },
    );

    it("shows the folder name only for a Session Card first seen partway through its Session", async () => {
      await prompt("not known to be the first prompt");
      await prompt("a later prompt");

      expect(label()).toEqual({ folder: "agent-monitor", prompt: null });
    });

    it("uses the last folder of a POSIX cwd", async () => {
      await post(fixture("SessionStart-startup", { ...session, cwd: "/home/dev/projects/site/" }));

      expect(label()?.folder).toBe("site");
    });
  });

  describe("colour", () => {
    it("gives each Session Card a palette colour that stays the same for its Session's lifetime", async () => {
      const session = { session_id: "colourful" };
      const colours: string[] = [];
      for (const name of ["SessionStart-startup", "UserPromptSubmit", "Stop", "SessionEnd-other"]) {
        await post(fixture(name, session));
        colours.push(core.getSessionCards()[0]!.colour);
      }

      expect(SESSION_CARD_PALETTE).toContain(colours[0]);
      expect(new Set(colours).size).toBe(1);
    });

    it("gives concurrent Sessions different colours while the palette lasts", async () => {
      for (let i = 0; i < SESSION_CARD_PALETTE.length; i++) {
        await post(fixture("SessionStart-startup", { session_id: `session-${i}` }));
      }

      const colours = core.getSessionCards().map((b) => b.colour);
      expect(new Set(colours)).toEqual(new Set(SESSION_CARD_PALETTE));
    });
  });

  describe("subscribing", () => {
    it("sends the new snapshot to subscribers after each event", async () => {
      const snapshots: SessionCardSnapshot[] = [];
      core.subscribe((snapshot) => snapshots.push(snapshot));

      await post(fixture("SessionStart-startup", { session_id: "s" }));
      await post(fixture("UserPromptSubmit", { session_id: "s" }));

      expect(snapshots.map((s) => s.map((b) => b.state))).toEqual([["idle"], ["working"]]);
      expect(snapshots.at(-1)).toEqual(core.getSessionCards());
    });

    it("sends nothing for a rejected request", async () => {
      const snapshots: SessionCardSnapshot[] = [];
      core.subscribe((snapshot) => snapshots.push(snapshot));

      await post(fixture("SessionStart-startup"), { secret: "wrong" });

      expect(snapshots).toEqual([]);
    });

    it("stops sending once unsubscribed", async () => {
      const snapshots: SessionCardSnapshot[] = [];
      const unsubscribe = core.subscribe((snapshot) => snapshots.push(snapshot));

      await post(fixture("SessionStart-startup", { session_id: "s" }));
      unsubscribe();
      await post(fixture("UserPromptSubmit", { session_id: "s" }));

      expect(snapshots).toHaveLength(1);
    });

    it("never lets a subscriber change a snapshot already sent", async () => {
      let sent: SessionCardSnapshot = [];
      core.subscribe((snapshot) => (sent = snapshot));

      await post(fixture("SessionStart-startup"));

      expect(Object.isFrozen(sent)).toBe(true);
      expect(Object.isFrozen(sent[0])).toBe(true);
      expect(Object.isFrozen(sent[0]?.label)).toBe(true);
    });

    it("never lets a subscriber change a Step already sent", async () => {
      let sent: SessionCardSnapshot = [];
      core.subscribe((snapshot) => (sent = snapshot));

      await post(fixture("PostToolUse-PowerShell-subagent"));

      const steps = sent[0]!.steps;
      expect(Object.isFrozen(steps)).toBe(true);
      expect(Object.isFrozen(steps[0])).toBe(true);
      expect(Object.isFrozen(steps[0]?.subagent)).toBe(true);
    });

    it("keeps answering hooks and notifying others when a subscriber throws", async () => {
      const snapshots: SessionCardSnapshot[] = [];
      core.subscribe(() => {
        throw new Error("renderer gone");
      });
      core.subscribe((snapshot) => snapshots.push(snapshot));

      const res = await post(fixture("SessionStart-startup"));

      expect(res).toEqual({ status: 200, body: "" });
      expect(snapshots).toHaveLength(1);
    });
  });

  describe("permission Holds", () => {
    const session = { session_id: "asking" };
    const card = (sessionId = "asking") => core.getSessionCards().find((b) => b.sessionId === sessionId);
    const holds = (sessionId = "asking") =>
      (card(sessionId)?.holds ?? []).filter((h): h is PermissionHold => h.kind === "permission");

    it("Holds a PermissionRequest and shows its tool and input on the Session Card as Needs you", async () => {
      await post(fixture("UserPromptSubmit", session));
      const { response } = await hold(fixture("PermissionRequest-PowerShell-suggestions", session));

      expect(card()?.state).toBe("needs-you");
      expect(holds()).toEqual([
        {
          kind: "permission",
          id: expect.any(Number),
          toolName: "PowerShell",
          summary: "npm --version",
          cwd: "C:\\work\\agent-monitor",
          input: { command: "npm --version", description: "Check npm version" },
          inputShortened: false,
          alwaysAllow: ["Allow PowerShell(npm --version) for this project (just you)"],
          status: "held",
          heldSince: expect.any(Number),
          heldUntil: expect.any(Number),
          subagent: null,
        },
      ]);
      expect(await stillWaiting(response)).toBe(true);
    });

    it("says when the Hold started and when it Falls through, for the overlay's countdown", async () => {
      const before = Date.now();
      await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
      const [held] = holds();

      expect(held!.heldSince).toBeGreaterThanOrEqual(before);
      expect(held!.heldSince).toBeLessThanOrEqual(Date.now());
      expect(held!.heldUntil).toBe(held!.heldSince + HOLD_MS);
    });

    it.each([
      // From the recorded Grep fixture: the rule is wider than the call that asked for it.
      ["the recorded Grep request", {}, "PermissionRequest-Grep-suggestions", ["Allow Read(//c/Users/user/.claude/**) for this Session"]],
      [
        "every kind of permission update",
        {
          permission_suggestions: [
            { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }, { toolName: "WebSearch" }], behavior: "allow", destination: "projectSettings" },
            { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "rm:*" }], behavior: "deny", destination: "userSettings" },
            { type: "addRules", rules: [{ toolName: "Edit" }], behavior: "ask", destination: "somewhereNew" },
            { type: "replaceRules", rules: [{ toolName: "Read" }], behavior: "allow", destination: "session" },
            { type: "removeRules", rules: [{ toolName: "Bash", ruleContent: "git push:*" }], behavior: "allow", destination: "localSettings" },
            { type: "setMode", mode: "acceptEdits", destination: "session" },
            { type: "addDirectories", directories: ["D:\\shared", "D:\\data"], destination: "session" },
            { type: "removeDirectories", directories: ["D:\\old"], destination: "localSettings" },
            { type: "somethingNew", detail: 1 },
          ],
        },
        "PermissionRequest-Bash-suggestions",
        [
          "Allow Bash(npm test:*), WebSearch for this project (everyone, in .claude/settings.json)",
          "Deny Bash(rm:*) for all your projects",
          "Always ask before Edit in somewhereNew",
          "Replace the allow rules with Read for this Session",
          "Remove the allow rule Bash(git push:*) for this project (just you)",
          "Switch to acceptEdits mode for this Session",
          "Give access to D:\\shared, D:\\data for this Session",
          "Remove access to D:\\old for this project (just you)",
          '{"type":"somethingNew","detail":1}',
        ],
      ],
    ] as const)("says what Always allow would change, for %s", async (_, overrides, name, expected) => {
      await hold(fixture(name, { ...session, ...overrides }));

      expect(holds()[0]?.alwaysAllow).toEqual(expected);
    });

    it("shows the folder each call would run in, which the Session Card's folder name alone can't tell apart", async () => {
      await post(fixture("UserPromptSubmit", session));
      await hold(fixture("PermissionRequest-PowerShell-suggestions", { ...session, cwd: "D:\\Old\\agent-monitor" }));
      await hold(fixture("PermissionRequest-Bash-suggestions", { ...session, cwd: undefined }));

      expect(card()?.label.folder).toBe("agent-monitor");
      expect(holds().map((h) => h.cwd)).toEqual(["D:\\Old\\agent-monitor", ""]);
    });

    it("says when the Input it shows has been shortened, since Allow approves the whole call", async () => {
      const long = "x".repeat(20_000);
      await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
      await hold(fixture("PermissionRequest-PowerShell-suggestions", { ...session, tool_input: { command: long } }));

      expect(holds().map((h) => h.inputShortened)).toEqual([false, true]);
    });

    it("says the Input it shows isn't what was sent when a mark in it was replaced", async () => {
      // Short, but the mark that sets the core's notes apart can't be shown as sent.
      await hold(fixture("PermissionRequest-PowerShell-suggestions", { ...session, tool_input: { command: `echo ${LEFT_OUT_MARK}` } }));

      expect(holds().map((h) => [h.inputShortened, h.input])).toEqual([
        [true, { command: `echo ${LEFT_OUT_MARK_STAND_IN}` }],
      ]);
    });

    const decision = (decision: Payload) =>
      JSON.parse(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }));

    it.each([
      ["allow", { behavior: "allow" }, "working"],
      // Like No in VS Code, Deny ends Claude's turn. That turn sends no Stop, so the Session Card goes to Idle itself.
      ["deny", { behavior: "deny", message: "The user denied this in Agent Monitor.", interrupt: true }, "idle"],
      [
        "always-allow",
        {
          behavior: "allow",
          // The request's permission_suggestions, passed back as they came.
          updatedPermissions: [
            {
              type: "addRules",
              rules: [{ toolName: "PowerShell", ruleContent: "npm --version" }],
              behavior: "allow",
              destination: "localSettings",
            },
          ],
        },
        "working",
      ],
    ] as const)("answers the Session with %s, and the Session Card moves on", async (answer, expected, state) => {
      await post(fixture("UserPromptSubmit", session));
      const { response } = await hold(fixture("PermissionRequest-PowerShell-suggestions", session));

      expect(core.answerPermission(holds()[0]!.id, answer)).toBe(true);

      const res = await response;
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual(decision(expected));
      expect(card()?.state).toBe(state);
      expect(holds()).toEqual([]);
    });

    it("keeps a Session Card at Needs you after a Deny while another prompt still waits", async () => {
      await post(fixture("UserPromptSubmit", session));
      await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
      await hold(fixture("PermissionRequest-Bash-suggestions", session));
      const [powerShell, bash] = holds();

      core.answerPermission(powerShell!.id, "deny");
      expect(card()?.state).toBe("needs-you");

      core.answerPermission(bash!.id, "allow");
      expect(card()?.state).toBe("working");
    });

    it("offers Always allow only when Claude Code sent permission suggestions", async () => {
      await hold(fixture("PermissionRequest-PowerShell-suggestions", { ...session, permission_suggestions: [] }));
      await hold(fixture("PermissionRequest-Bash-suggestions", { ...session, permission_suggestions: undefined }));

      expect(holds().map((h) => h.alwaysAllow)).toEqual([[], []]);
      expect(core.answerPermission(holds()[0]!.id, "always-allow")).toBe(false);
      expect(holds()).toHaveLength(2);
    });

    it("shows a Subagent's permission prompt on its parent Session's Card", async () => {
      await post(fixture("SubagentStart-general-purpose", session));
      await hold(fixture("PermissionRequest-PowerShell-subagent-suggestions", session));

      expect(core.getSessionCards().map((b) => b.sessionId)).toEqual(["asking"]);
      expect(holds()[0]).toMatchObject({
        toolName: "PowerShell",
        summary: "npm --version",
        subagent: { id: "afe02f9258efa7165", type: "general-purpose" },
      });
    });

    it("puts Session Cards that need the user first, keeping the order Sessions were first seen", async () => {
      for (const id of ["first", "second", "third", "fourth"]) {
        await post(fixture("UserPromptSubmit", { session_id: id }));
      }
      await hold(fixture("PermissionRequest-PowerShell-suggestions", { session_id: "fourth" }));
      await hold(fixture("PermissionRequest-Bash-suggestions", { session_id: "second" }));

      expect(core.getSessionCards().map((b) => [b.sessionId, b.state])).toEqual([
        ["second", "needs-you"],
        ["fourth", "needs-you"],
        ["first", "working"],
        ["third", "working"],
      ]);

      core.answerPermission(holds("second")[0]!.id, "allow");
      expect(core.getSessionCards().map((b) => b.sessionId)).toEqual(["fourth", "first", "second", "third"]);
    });

    describe("several at once", () => {
      beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
      afterEach(() => void vi.useRealTimers());

      it("Holds parallel prompts within a Session independently, each with its own timer", async () => {
        await post(fixture("UserPromptSubmit", session));
        const first = await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        // The second and third prompts arrive a quarter of the Hold after the first.
        await vi.advanceTimersByTimeAsync(HOLD_MS / 4);
        const second = await hold(fixture("PermissionRequest-Bash-suggestions", session));
        const third = await hold(fixture("PermissionRequest-Grep-suggestions", session));
        const [, bash, grep] = holds();

        core.answerPermission(grep!.id, "deny");
        expect(JSON.parse((await third.response).body).hookSpecificOutput.decision.behavior).toBe("deny");
        expect(holds().map((h) => h.toolName)).toEqual(["PowerShell", "Bash"]);
        expect(card()?.state).toBe("needs-you");

        // The first prompt's Hold ends; the second still has a quarter of its own left.
        await vi.advanceTimersByTimeAsync((HOLD_MS * 3) / 4);
        expect(await first.response).toEqual({ status: 200, body: "" });
        expect(holds().map((h) => [h.toolName, h.status])).toEqual([
          ["PowerShell", "fallen-through"],
          ["Bash", "held"],
        ]);

        core.answerPermission(bash!.id, "allow");
        expect(JSON.parse((await second.response).body).hookSpecificOutput.decision.behavior).toBe("allow");
        // The fallen-through prompt still waits on VS Code.
        expect(card()?.state).toBe("needs-you");
      });

      it("Holds prompts from different Sessions independently", async () => {
        const mine = await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        await vi.advanceTimersByTimeAsync(HOLD_MS / 2);
        const theirs = await hold(fixture("PermissionRequest-PowerShell-suggestions", { session_id: "other" }));

        await post(fixture("PostToolUse-PowerShell", { session_id: "other" }));
        expect(await theirs.response).toEqual({ status: 200, body: "" });
        expect(holds().map((h) => h.status)).toEqual(["held"]);

        await vi.advanceTimersByTimeAsync(HOLD_MS / 2);
        expect(await mine.response).toEqual({ status: 200, body: "" });
        expect(holds().map((h) => h.status)).toEqual(["fallen-through"]);
        expect(holds("other")).toEqual([]);
      });

      it("ends only one of two identical prompts when one tool call finishes", async () => {
        const first = await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        const [, second] = holds();

        await post(fixture("PostToolUse-PowerShell", session));

        expect(await first.response).toEqual({ status: 200, body: "" });
        expect(holds()).toEqual([second]);
      });

      it.each(["allow", "always-allow"] as const)(
        "keeps the other of two identical prompts when the call answered here with %s finishes",
        async (answer) => {
          await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
          await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
          const [first, second] = holds();

          core.answerPermission(first!.id, answer);
          await post(fixture("PostToolUse-PowerShell", session));
          expect(holds()).toEqual([second]);
          expect(card()?.state).toBe("needs-you");

          // The next call to finish can only be the other one, answered in VS Code.
          await post(fixture("PostToolUse-PowerShell", session));
          expect(holds()).toEqual([]);
          expect(card()?.state).toBe("working");
        },
      );

      it.each([
        ["the next prompt", "UserPromptSubmit"],
        ["the Session ending", "SessionEnd-other"],
      ])("forgets a call answered here that never finished on %s", async (_, next) => {
        await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        core.answerPermission(holds()[0]!.id, "allow");
        await post(fixture(next, session));

        // The same call again, this time answered in VS Code.
        await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        await post(fixture("PostToolUse-PowerShell", session));

        expect(holds()).toEqual([]);
      });

      it("expects no tool call to finish after a Deny", async () => {
        await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        core.answerPermission(holds()[0]!.id, "deny");

        await post(fixture("PostToolUse-PowerShell", session));

        expect(holds()).toEqual([]);
      });
    });

    it("treats a Hold whose hook gave up waiting as fallen through", async () => {
      // Claude Code stops the hook when its own timeout runs out, or when the Session is interrupted.
      await post(fixture("UserPromptSubmit", session));
      const controller = new AbortController();
      const applied = nextSnapshot();
      const request = fetch(`${baseUrl}/hooks/PermissionRequest`, {
        method: "POST",
        headers: { [SECRET_HEADER]: SECRET },
        body: JSON.stringify(fixture("PermissionRequest-PowerShell-suggestions", session)),
        signal: controller.signal,
      }).catch(() => {});
      await applied;
      const fellThrough = nextSnapshot();

      controller.abort();
      await request;
      await fellThrough;

      expect(holds().map((h) => h.status)).toEqual(["fallen-through"]);
      expect(card()?.state).toBe("needs-you");
    });

    describe("answered in VS Code during the Hold", () => {
      it.each([
        ["PermissionRequest-PowerShell-suggestions", "PostToolUse-PowerShell"],
        ["PermissionRequest-Bash-suggestions", "PostToolUseFailure-Bash"],
      ])("ends the Hold for %s when its %s arrives", async (request, finished) => {
        await post(fixture("UserPromptSubmit", session));
        const { response } = await hold(fixture(request, session));

        await post(fixture(finished, session));

        expect(await response).toEqual({ status: 200, body: "" });
        expect(holds()).toEqual([]);
        expect(card()?.state).toBe("working");
      });

      it("matches the tool call by tool name and input, whatever order the input's fields come in", async () => {
        await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        await post(fixture("PostToolUse-PowerShell", { ...session, tool_input: { command: "npm --version" } }));
        await post(fixture("PostToolUse-PowerShell", { ...session, tool_name: "Bash" }));
        expect(holds()).toHaveLength(1);

        await post(
          fixture("PostToolUse-PowerShell", {
            ...session,
            tool_input: { description: "Check npm version", command: "npm --version" },
          }),
        );
        expect(holds()).toEqual([]);
      });

      it("matches the tool call to whoever asked: the Session itself or one of its Subagents", async () => {
        const subagentCall = fixture("PermissionRequest-PowerShell-subagent-suggestions", session);
        const ofSubagent = { ...session, agent_id: subagentCall.agent_id, tool_input: subagentCall.tool_input };
        await post(fixture("SubagentStart-general-purpose", session));
        // The Session asks first, for the very same call.
        await hold(fixture("PermissionRequest-PowerShell-suggestions", { ...session, tool_input: subagentCall.tool_input }));
        await hold(subagentCall);
        const [sessionHold] = holds();

        await post(fixture("PostToolUse-PowerShell-subagent", ofSubagent));

        expect(holds()).toEqual([sessionHold]);
      });

      it("ignores a matching tool call from another Session", async () => {
        await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        await post(fixture("PostToolUse-PowerShell", { session_id: "someone-else" }));

        expect(holds()).toHaveLength(1);
      });
    });

    describe("expiry", () => {
      // Only the core's own timers: the HTTP client and server keep running in real time.
      beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
      afterEach(() => void vi.useRealTimers());

      it("Falls through when the Hold ends: an empty 200, and the Session Card stays Needs you with no buttons", async () => {
        await post(fixture("UserPromptSubmit", session));
        const { response } = await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        const [held] = holds();

        await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
        expect(holds().map((h) => h.status)).toEqual(["held"]);

        await vi.advanceTimersByTimeAsync(1);
        expect(await response).toEqual({ status: 200, body: "" });
        expect(card()?.state).toBe("needs-you");
        expect(holds()).toEqual([{ ...held, status: "fallen-through" }]);
        // Its buttons no longer work: only VS Code can answer it now.
        expect(core.answerPermission(held!.id, "allow")).toBe(false);
      });

      it("clears a fallen-through prompt when its tool call finishes after Allow in VS Code", async () => {
        await post(fixture("UserPromptSubmit", session));
        await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        await vi.advanceTimersByTimeAsync(HOLD_MS);

        await post(fixture("PostToolUse-PowerShell", session));

        expect(holds()).toEqual([]);
        expect(card()?.state).toBe("working");
      });

      it.each([
        ["the next prompt", "UserPromptSubmit", "working"],
        ["the Session ending", "SessionEnd-other", "ended"],
      ])("clears a fallen-through prompt denied in VS Code on %s", async (_, next, state) => {
        // Deny in VS Code sends no event at all, so the Session moving on is the first sign of it.
        await post(fixture("UserPromptSubmit", session));
        await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
        await vi.advanceTimersByTimeAsync(HOLD_MS);
        await post(fixture("Stop", session));
        expect(card()?.state).toBe("needs-you");

        await post(fixture(next, session));

        expect(holds()).toEqual([]);
        expect(card()?.state).toBe(state);
      });
    });

    it("does nothing for an answer to a Hold it doesn't know", async () => {
      await hold(fixture("PermissionRequest-PowerShell-suggestions", session));
      const [held] = holds();

      expect(core.answerPermission(held!.id + 1, "allow")).toBe(false);
      expect(core.answerPermission(held!.id, "allow")).toBe(true);
      expect(core.answerPermission(held!.id, "deny")).toBe(false);
    });
  });

  describe("question Holds", () => {
    // A question comes as a PermissionRequest for AskUserQuestion. VS Code shows it at the same
    // time, and whichever is answered first wins, as for a permission prompt.
    const session = { session_id: "asking" };
    const card = () => core.getSessionCards().find((b) => b.sessionId === "asking");
    const holds = () => (card()?.holds ?? []).filter((h): h is QuestionHold => h.kind === "question");

    it("Holds a question and shows it with its options on the Session Card as Needs you", async () => {
      await post(fixture("UserPromptSubmit", session));
      const { response } = await hold(fixture("PermissionRequest-AskUserQuestion", session));

      expect(card()?.state).toBe("needs-you");
      expect(holds()).toEqual([
        {
          kind: "question",
          id: expect.any(Number),
          questions: [
            {
              question: "What is your favourite colour?",
              header: "Colour",
              options: [
                { label: "Red", description: "Warm and bold." },
                { label: "Green", description: "Calm and natural." },
                { label: "Blue", description: "Cool and steady." },
                { label: "Yellow", description: "Bright and cheerful." },
              ],
              multiSelect: false,
            },
          ],
          status: "held",
          heldSince: expect.any(Number),
          heldUntil: expect.any(Number),
          subagent: null,
        },
      ]);
      expect(await stillWaiting(response)).toBe(true);
    });

    const recorded = fixture("PermissionRequest-AskUserQuestion").tool_input as { questions: Payload[] };

    /** The PermissionRequest hook output that answers `questions` with `answers`. */
    const answered = (questions: unknown, answers: Record<string, string>) => ({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow", updatedInput: { questions, answers } },
      },
    });

    it("answers a single-select question with the option chosen, and the Session Card goes back to Working", async () => {
      await post(fixture("UserPromptSubmit", session));
      const { response } = await hold(fixture("PermissionRequest-AskUserQuestion", session));

      expect(core.answerQuestion(holds()[0]!.id, [{ options: ["Green"], other: "" }])).toBe(true);

      const res = await response;
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual(
        answered(recorded.questions, { "What is your favourite colour?": "Green" }),
      );
      expect(card()?.state).toBe("working");
      expect(holds()).toEqual([]);
    });

    // Only single-select questions were recorded, so the others are built from the recorded shape.
    const asking = (questions: Payload[]) =>
      fixture("PermissionRequest-AskUserQuestion", { ...session, tool_input: { questions } });
    const colours = recorded.questions[0]!;
    const fruits = {
      question: "Which fruits do you like?",
      header: "Fruit",
      options: [
        { label: "Apple", description: "Crisp." },
        { label: "Banana", description: "Soft." },
        { label: "Cherry", description: "Small." },
      ],
      multiSelect: true,
    };

    it("answers a multi-select question with the options ticked, joined with commas in the order they're listed", async () => {
      const { response } = await hold(asking([fruits]));

      expect(core.answerQuestion(holds()[0]!.id, [{ options: ["Cherry", "Apple"], other: "" }])).toBe(true);

      expect(JSON.parse((await response).body)).toEqual(
        answered([fruits], { "Which fruits do you like?": "Apple, Cherry" }),
      );
    });

    it.each([
      ["a single-select question", colours, [], "What is your favourite colour?", "Purple"],
      ["a multi-select question (after the options ticked)", fruits, ["Banana"], "Which fruits do you like?", "Banana, Purple"],
    ])("answers %s with the text typed into Other", async (_, question, options, text, expected) => {
      const { response } = await hold(asking([question]));

      expect(core.answerQuestion(holds()[0]!.id, [{ options, other: "  Purple " }])).toBe(true);

      expect(JSON.parse((await response).body)).toEqual(answered([question], { [text]: expected }));
    });

    it("shows every question of a call that asks several, and answers them together", async () => {
      const { response } = await hold(asking([colours, fruits]));
      expect(holds()[0]!.questions.map((q) => [q.header, q.multiSelect])).toEqual([
        ["Colour", false],
        ["Fruit", true],
      ]);

      core.answerQuestion(holds()[0]!.id, [
        { options: ["Blue"], other: "" },
        { options: ["Apple", "Banana"], other: "" },
      ]);

      expect(JSON.parse((await response).body)).toEqual(
        answered([colours, fruits], {
          "What is your favourite colour?": "Blue",
          "Which fruits do you like?": "Apple, Banana",
        }),
      );
    });

    it("answers a question whatever its text, even text JavaScript objects treat specially", async () => {
      const { response } = await hold(asking([{ ...colours, question: "__proto__" }]));

      expect(core.answerQuestion(holds()[0]!.id, [{ options: ["Red"], other: "" }])).toBe(true);

      const { answers } = JSON.parse((await response).body).hookSpecificOutput.decision.updatedInput;
      expect(Object.entries(answers)).toEqual([["__proto__", "Red"]]);
    });

    it.each([
      ["no answer for the second question", [{ options: ["Red"], other: "" }]],
      [
        "more answers than questions",
        [
          { options: ["Red"], other: "" },
          { options: ["Apple"], other: "" },
          { options: ["Apple"], other: "" },
        ],
      ],
      ["an option the question doesn't have", [{ options: ["Purple"], other: "" }, { options: ["Apple"], other: "" }]],
      ["two options for a single-select question", [{ options: ["Red", "Blue"], other: "" }, { options: ["Apple"], other: "" }]],
      ["an option and Other for a single-select question", [{ options: ["Red"], other: "Purple" }, { options: ["Apple"], other: "" }]],
      ["nothing chosen", [{ options: ["Red"], other: "" }, { options: [], other: "  " }]],
    ])("refuses answers with %s, and keeps Holding", async (_, answers) => {
      const { response } = await hold(asking([colours, fruits]));

      expect(core.answerQuestion(holds()[0]!.id, answers)).toBe(false);

      expect(holds().map((h) => h.status)).toEqual(["held"]);
      expect(await stillWaiting(response)).toBe(true);
    });

    it("answers a question only as a question, and a permission prompt only as one", async () => {
      await hold(asking([colours]));
      await hold(fixture("PermissionRequest-Bash-suggestions", session));
      const [question, permission] = card()!.holds;

      expect(core.answerPermission(question!.id, "allow")).toBe(false);
      expect(core.answerQuestion(permission!.id, [{ options: ["Red"], other: "" }])).toBe(false);
      expect(card()!.holds).toHaveLength(2);
    });

    it("ends the Hold when the question is answered in VS Code, though its PostToolUse adds the answers to the input", async () => {
      await post(fixture("UserPromptSubmit", session));
      const { response } = await hold(fixture("PermissionRequest-AskUserQuestion", session));

      await post(fixture("PostToolUse-AskUserQuestion", session));

      expect(await response).toEqual({ status: 200, body: "" });
      expect(holds()).toEqual([]);
      expect(card()?.state).toBe("working");
    });

    it("keeps the other of two identical questions when the one answered here finishes", async () => {
      await hold(fixture("PermissionRequest-AskUserQuestion", session));
      await hold(fixture("PermissionRequest-AskUserQuestion", session));
      const [first, second] = holds();

      core.answerQuestion(second!.id, [{ options: ["Green"], other: "" }]);
      await post(fixture("PostToolUse-AskUserQuestion", session));

      expect(holds()).toEqual([first]);
      expect(card()?.state).toBe("needs-you");
    });

    it("recognises the question answered in VS Code by its questions alone, whatever else its PostToolUse adds", async () => {
      await hold(fixture("PermissionRequest-AskUserQuestion", session));
      const finished = fixture("PostToolUse-AskUserQuestion", session);

      await post({ ...finished, tool_input: { ...(finished.tool_input as Payload), annotations: { note: "typed" } } });

      expect(holds()).toEqual([]);
    });

    it("keeps Holding when a different question is answered in VS Code", async () => {
      await hold(asking([fruits]));

      await post(fixture("PostToolUse-AskUserQuestion", session));

      expect(holds().map((h) => h.status)).toEqual(["held"]);
    });

    it.each([
      ["no questions", { questions: [] }],
      ["a question with no options", { questions: [{ question: "Why?", header: "Why" }] }],
      ["an option with no label", { questions: [{ ...colours, options: [{ description: "Unnamed." }] }] }],
      ["no input at all", undefined],
      // Answers are keyed by question text, so one answer would overwrite the other.
      ["the same question text twice", { questions: [colours, { ...fruits, question: colours.question }] }],
      // The answer names the option by its label, which would match both.
      [
        "two options with the same label",
        { questions: [{ ...fruits, options: [...fruits.options, { label: "Apple", description: "Green." }] }] },
      ],
    ])("doesn't Hold a question with %s, leaving it to VS Code", async (_, toolInput) => {
      await post(fixture("UserPromptSubmit", session));

      const res = await post(fixture("PermissionRequest-AskUserQuestion", { ...session, tool_input: toolInput }));

      expect(res).toEqual({ status: 200, body: "" });
      expect(card()?.holds).toEqual([]);
      expect(card()?.state).toBe("working");
    });

    describe("expiry", () => {
      beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
      afterEach(() => void vi.useRealTimers());

      it("Falls through when the Hold ends: an empty 200, and the Session Card stays Needs you, showing the question it can no longer answer", async () => {
        await post(fixture("UserPromptSubmit", session));
        const { response } = await hold(fixture("PermissionRequest-AskUserQuestion", session));
        const [held] = holds();

        await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
        expect(holds().map((h) => h.status)).toEqual(["held"]);

        await vi.advanceTimersByTimeAsync(1);
        expect(await response).toEqual({ status: 200, body: "" });
        expect(card()?.state).toBe("needs-you");
        expect(holds()).toEqual([{ ...held, status: "fallen-through" }]);
        expect(core.answerQuestion(held!.id, [{ options: ["Red"], other: "" }])).toBe(false);
      });

      it.each([
        ["its answer in VS Code", "PostToolUse-AskUserQuestion", "working"],
        ["the next prompt", "UserPromptSubmit", "working"],
        ["the Session ending", "SessionEnd-other", "ended"],
      ])("clears a fallen-through question on %s", async (_, next, state) => {
        await post(fixture("UserPromptSubmit", session));
        await hold(fixture("PermissionRequest-AskUserQuestion", session));
        await vi.advanceTimersByTimeAsync(HOLD_MS);

        await post(fixture(next, session));

        expect(holds()).toEqual([]);
        expect(card()?.state).toBe(state);
      });
    });
  });

  describe("Dismiss and clean-up", () => {
    const session = { session_id: "done" };

    it.each([
      ["clear", fixture("SessionEnd-clear", session)],
      ["resume", fixture("SessionEnd-other", { ...session, reason: "resume" })],
    ])("removes the Session Card when its Session ends because of %s, as a new Session replaces it", async (_, end) => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("PostToolUse-Bash", session));
      await post(fixture("Stop", session));
      const stepId = core.getSessionCards()[0]!.steps[0]!.id;

      await post(end);

      expect(core.getSessionCards()).toEqual([]);
      expect(core.getStepDetails("done", stepId)).toBeNull();
    });

    it("never reuses a removed Session Card's Step ids, so a late request for its details finds nothing", async () => {
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("PostToolUse-Bash", session));
      const oldStepId = core.getSessionCards()[0]!.steps[0]!.id;
      await post(fixture("SessionEnd-clear", session));

      // Resuming the cleared conversation reuses its session ID.
      await post(fixture("SessionStart-resume", session));
      await post(fixture("PostToolUse-Read", session));

      expect(core.getSessionCards()[0]!.steps.map((s) => s.id)).not.toContain(oldStepId);
      expect(core.getStepDetails("done", oldStepId)).toBeNull();
    });

    it("keeps a Session Card that ended for any other reason, at Ended, until it's Dismissed", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("SessionEnd-other", session));

      expect(core.getSessionCards().map((c) => c.state)).toEqual(["ended"]);
    });

    it("hides a Dismissed Session Card and keeps showing the others", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("SessionStart-startup", { session_id: "other" }));

      const published = nextSnapshot();
      expect(core.dismiss("done")).toBe(true);

      expect((await published).map((c) => c.sessionId)).toEqual(["other"]);
      expect(core.getSessionCards().map((c) => c.sessionId)).toEqual(["other"]);
    });

    it("shows a Dismissed Session Card again, with its Steps, when its Session does anything new", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("PostToolUse-Bash", session));
      await post(fixture("Stop", session));
      core.dismiss("done");

      await post(fixture("UserPromptSubmit", session));

      const [card] = core.getSessionCards();
      expect(card).toMatchObject({ sessionId: "done", state: "working" });
      expect(card!.steps.map((s) => s.name)).toEqual(["Bash"]);
    });

    it("forgets an Ended Session's Steps once its Session Card is Dismissed, as it will never come back", async () => {
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("PostToolUse-Bash", session));
      await post(fixture("SessionEnd-other", session));
      const stepId = core.getSessionCards()[0]!.steps[0]!.id;

      expect(core.dismiss("done")).toBe(true);

      expect(core.getSessionCards()).toEqual([]);
      expect(core.getStepDetails("done", stepId)).toBeNull();
    });

    it("shows a resumed conversation as a new Session Card once its Ended Session Card was Dismissed", async () => {
      // Resuming a conversation reuses its session ID, as the recorded fixtures show.
      await post(fixture("UserPromptSubmit", session));
      await post(fixture("PostToolUse-Bash", session));
      await post(fixture("SessionEnd-other", session));
      core.dismiss("done");

      await post(fixture("SessionStart-resume", session));

      expect(core.getSessionCards()).toEqual([
        expect.objectContaining({ sessionId: "done", state: "idle", steps: [] }),
      ]);
    });

    it("shows a Dismissed Session Card again, at Ended, when its Session ends", async () => {
      await post(fixture("SessionStart-startup", session));
      core.dismiss("done");

      await post(fixture("SessionEnd-other", session));

      expect(core.getSessionCards().map((c) => c.state)).toEqual(["ended"]);
    });

    it("does nothing when asked to Dismiss a Session it doesn't know", async () => {
      await post(fixture("SessionStart-startup", session));
      const before = core.getSessionCards();

      expect(core.dismiss("unknown")).toBe(false);
      expect(core.getSessionCards()).toBe(before);
    });

    it("keeps a Dismissed Session Card hidden for an event that changes nothing", async () => {
      await post(fixture("SessionStart-startup", session));
      await post(fixture("Stop", session));
      core.dismiss("done");

      // Claude Code sends a SubagentStop with no SubagentStart after every Stop. It isn't activity.
      await post(fixture("SubagentStop", session));

      expect(core.getSessionCards()).toEqual([]);
    });
  });

  describe("jump back", () => {
    const SESSION_ID = "95364cf8-80ba-42fc-84ba-670d5c5be3f3";

    it("brings the Session's VS Code window forward, then opens its tab", async () => {
      await post(fixture("SessionStart-startup"));

      await core.jumpBack(SESSION_ID);

      expect(opened).toEqual([
        "window C:\\work\\agent-monitor",
        `link vscode://anthropic.claude-code/open?session=${SESSION_ID}`,
      ]);
    });

    it("opens the tab only once the window has come forward", async () => {
      await post(fixture("SessionStart-startup"));
      let finishWindow = () => {};
      windowFinished = new Promise((resolve) => (finishWindow = resolve));

      const jumped = core.jumpBack(SESSION_ID);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(opened).toEqual(["window C:\\work\\agent-monitor"]);

      finishWindow();
      await jumped;
      expect(opened).toHaveLength(2);
      expect(opened[1]).toMatch(/^link /);
    });

    it("finishes one jump back before starting the next, so a link can't land in the next Session's window", async () => {
      const OTHER_ID = "other-session";
      await post(fixture("SessionStart-startup"));
      await post(fixture("SessionStart-startup", { session_id: OTHER_ID, cwd: "C:\\work\\other" }));
      let finishWindow = () => {};
      windowFinished = new Promise((resolve) => (finishWindow = resolve));

      const first = core.jumpBack(SESSION_ID);
      const second = core.jumpBack(OTHER_ID);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(opened).toEqual(["window C:\\work\\agent-monitor"]);

      finishWindow();
      await Promise.all([first, second]);
      expect(opened).toEqual([
        "window C:\\work\\agent-monitor",
        `link vscode://anthropic.claude-code/open?session=${SESSION_ID}`,
        "window C:\\work\\other",
        `link vscode://anthropic.claude-code/open?session=${OTHER_ID}`,
      ]);
    });

    it("goes on to the next jump back after one fails", async () => {
      await post(fixture("SessionStart-startup"));
      failingCalls.add("window");

      await Promise.all([core.jumpBack(SESSION_ID), core.jumpBack(SESSION_ID)]);

      expect(opened).toEqual(["window C:\\work\\agent-monitor", "window C:\\work\\agent-monitor"]);
    });

    it("still brings the window forward, and fails quietly, when the Session's link fails", async () => {
      await post(fixture("SessionStart-startup"));
      failingCalls.add("link");

      await expect(core.jumpBack(SESSION_ID)).resolves.toBeUndefined();

      expect(opened[0]).toBe("window C:\\work\\agent-monitor");
    });

    it("doesn't open the link when the window can't be brought forward, as it would open in whichever window is in front", async () => {
      await post(fixture("SessionStart-startup"));
      failingCalls.add("window");

      await expect(core.jumpBack(SESSION_ID)).resolves.toBeUndefined();

      expect(opened).toEqual(["window C:\\work\\agent-monitor"]);
    });

    it("does nothing for a Session whose folder isn't known yet, then uses the first one seen", async () => {
      await post(fixture("UserPromptSubmit", { session_id: SESSION_ID, cwd: undefined }));

      await core.jumpBack(SESSION_ID);
      expect(opened).toEqual([]);

      await post(fixture("Stop", { session_id: SESSION_ID, cwd: "C:\\work\\other" }));
      await post(fixture("Stop", { session_id: SESSION_ID, cwd: "C:\\work\\other\\sub" }));
      await core.jumpBack(SESSION_ID);
      expect(opened[0]).toBe("window C:\\work\\other");
    });

    it("does nothing for a Session it doesn't know", async () => {
      await core.jumpBack("not-a-session");

      expect(opened).toEqual([]);
    });
  });

  it("answers every reporting-only event with an immediate empty 200", async () => {
    const names = ["SessionStart-startup", "UserPromptSubmit", "Stop", "SessionEnd-other", "PostToolUse-Bash"];
    for (const name of names) {
      expect(await post(fixture(name)), name).toEqual({ status: 200, body: "" });
    }
  });

  describe("listening", () => {
    const lanAddress = Object.values(os.networkInterfaces())
      .flat()
      .find((a) => a && a.family === "IPv4" && !a.internal)?.address;

    it.skipIf(!lanAddress)("can't be reached on a non-loopback address", async () => {
      const port = new URL(baseUrl).port;
      const attempt = fetch(`http://${lanAddress}:${port}/hooks`, {
        method: "POST",
        headers: { [SECRET_HEADER]: SECRET },
        body: JSON.stringify(fixture("SessionStart-startup")),
      });

      await expect(attempt).rejects.toThrow();
      expect(core.getSessionCards()).toEqual([]);
    });

    it("fails to listen on a port that's already in use", async () => {
      const other = createOverlayCore({ secret: SECRET, opener });

      await expect(other.listen(Number(new URL(baseUrl).port))).rejects.toThrow(/EADDRINUSE/);
    });
  });

  describe("bad requests", () => {
    it("rejects a body that isn't JSON with 400, then keeps serving", async () => {
      expect((await post("{not json")).status).toBe(400);
      expect(core.getSessionCards()).toEqual([]);

      expect((await post(fixture("SessionStart-startup"))).status).toBe(200);
    });

    it.each([
      ["no session_id", { hook_event_name: "SessionStart", cwd: "C:\\x" }],
      ["an empty session_id", { session_id: "", hook_event_name: "SessionStart", cwd: "C:\\x" }],
      ["a JSON array", ["SessionStart"]],
    ])("rejects a payload with %s with 400", async (_, payload) => {
      const res = await post(JSON.stringify(payload));

      expect(res.status).toBe(400);
      expect(core.getSessionCards()).toEqual([]);
    });

    it("survives a SessionStart whose source isn't a string, and keeps serving", async () => {
      // A value String() can't convert: it throws "Cannot convert object to primitive value".
      const res = await post(fixture("SessionStart-startup", { session_id: "odd", source: { toString: 1 } }));

      expect(res).toEqual({ status: 200, body: "" });
      expect(core.getSessionCards().map((b) => [b.sessionId, b.state])).toEqual([["odd", "idle"]]);
      expect((await post(fixture("UserPromptSubmit", { session_id: "odd" }))).status).toBe(200);
    });

    it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
      "keeps a valid, sendable state for an event named %s",
      async (event) => {
        await post(fixture("SessionStart-startup", { session_id: "s" }));
        await post(fixture("SessionStart-startup", { session_id: "s", hook_event_name: event }));

        expect(core.getSessionCards().map((b) => b.state)).toEqual(["idle"]);
        // Electron sends snapshots with the structured clone algorithm.
        expect(() => structuredClone(core.getSessionCards())).not.toThrow();
      },
    );

    it("answers 404 to anything but a POST under /hooks", async () => {
      expect((await post(fixture("SessionStart-startup"), { pathname: "/other" })).status).toBe(404);
      expect((await post(fixture("SessionStart-startup"), { method: "GET" })).status).toBe(404);
      expect((await post(fixture("SessionStart-startup"), { method: "PUT" })).status).toBe(404);
      expect(core.getSessionCards()).toEqual([]);
    });

    it("accepts a POST to /hooks itself", async () => {
      expect((await post(fixture("SessionStart-startup"), { pathname: "/hooks" })).status).toBe(200);
    });
  });

  describe("debug log", () => {
    let entries: DebugEntry[];
    let debugCore: OverlayCore;
    let debugUrl: string;

    beforeEach(async () => {
      entries = [];
      debugCore = createOverlayCore({ secret: SECRET, opener, debug: (entry) => entries.push(entry) });
      debugUrl = `http://127.0.0.1:${await debugCore.listen(0)}`;
    });

    afterEach(() => debugCore.close());

    const postToDebugCore = (payload: Payload, secret = SECRET) =>
      fetch(`${debugUrl}/hooks`, {
        method: "POST",
        headers: { [SECRET_HEADER]: secret },
        body: JSON.stringify(payload),
      });

    it("describes each event in the order it arrived, and what it did", async () => {
      await postToDebugCore(fixture("SessionStart-startup", { session_id: "s" }));
      await postToDebugCore(fixture("UserPromptSubmit", { session_id: "s" }));
      await postToDebugCore(fixture("SubagentStop", { session_id: "s" }));
      await postToDebugCore(fixture("SessionEnd-other", { session_id: "s" }));
      await postToDebugCore(fixture("UserPromptSubmit", { session_id: "t" }));
      await postToDebugCore(fixture("SessionEnd-clear", { session_id: "t" }));

      expect(entries).toEqual([
        { event: "SessionStart", sessionId: "s", source: "startup", outcome: "idle" },
        { event: "UserPromptSubmit", sessionId: "s", outcome: "working" },
        { event: "SubagentStop", sessionId: "s", agentId: "ab148492a618fa571", outcome: "ignored" },
        { event: "SessionEnd", sessionId: "s", reason: "other", outcome: "ended" },
        { event: "UserPromptSubmit", sessionId: "t", outcome: "working" },
        { event: "SessionEnd", sessionId: "t", reason: "clear", outcome: "removed" },
      ] satisfies DebugEntry[]);
    });

    it("never includes the prompt", async () => {
      await postToDebugCore(fixture("UserPromptSubmit", { prompt: "my secret plan" }));

      expect(JSON.stringify(entries)).not.toContain("my secret plan");
    });

    it("describes nothing for a rejected request", async () => {
      await postToDebugCore(fixture("SessionStart-startup"), "wrong");

      expect(entries).toEqual([]);
    });
  });

  describe("authentication", () => {
    it.each([
      ["missing", undefined],
      ["wrong", "not-the-secret"],
      ["empty", ""],
    ])("rejects a request whose secret is %s with 401 and creates no Session Card", async (_, secret) => {
      const res = await post(fixture("SessionStart-startup"), { secret });

      expect(res.status).toBe(401);
      expect(core.getSessionCards()).toEqual([]);
    });
  });
});
