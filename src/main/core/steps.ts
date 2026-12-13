// The Step recorder: turns hook events into a Session Card's Steps and keeps their input and result,
// with long text shortened to its start and end.
import { LEFT_OUT_MARK, LEFT_OUT_MARK_STAND_IN, type Step, type StepDetails, type Subagent } from "../../shared/session-card";

/** Each Session Card keeps its latest Steps up to this many, so memory stays bounded however long a Session runs. */
export const MAX_STEPS_PER_SESSION_CARD = 200;

const SUMMARY_LENGTH = 120;

/** One Session's Steps. */
export interface StepLog {
  /** The latest Steps, oldest first. Frozen, and replaced rather than changed when a Step is recorded. */
  readonly steps: readonly Step[];
  /**
   * Records the Step an event describes, if it describes one, dropping the oldest Step past
   * MAX_STEPS_PER_SESSION_CARD. `subagent` is the Subagent the event came from, or null for the Session
   * itself. Returns whether a Step was recorded.
   */
  record(payload: Record<string, unknown>, subagent: Subagent | null): boolean;
  /** A Step's input and result as kept, or null if there's no such Step (any more). */
  details(stepId: number): StepDetails | null;
}

/**
 * `newStepId` gives each new Step its id. It's shared by every Session's log, so a Session Card removed
 * and later recreated under the same session ID never reuses an id that an old request could still name.
 */
export function createStepLog(newStepId: () => number): StepLog {
  let steps: readonly Step[] = Object.freeze([]);
  const details = new Map<number, StepDetails>();

  return {
    get steps() {
      return steps;
    },
    record(payload, subagent) {
      const draft = describeStep(payload, subagent);
      if (!draft) return false;

      // The Agent call that launched a Subagent is shown on the Subagent's start Step, which is
      // where its Steps begin. The call finishes after SubagentStart, and for a foreground
      // Subagent only after SubagentStop, so the start Step is updated where it stands.
      const launched = launchedSubagentId(payload);
      const startIndex = launched
        ? steps.findIndex((s) => s.kind === "subagent-start" && s.subagent?.id === launched)
        : -1;
      if (startIndex !== -1) {
        const start = steps[startIndex]!;
        const next = [...steps];
        next[startIndex] = Object.freeze({
          ...start,
          revision: start.revision + 1,
          summary: draft.step.summary,
          outcome: draft.step.outcome,
        });
        details.set(start.id, keptDetails(draft.details));
        steps = Object.freeze(next);
        return true;
      }

      const step: Step = Object.freeze({ id: newStepId(), revision: 1, ...draft.step });
      if (step.subagent) Object.freeze(step.subagent);
      details.set(step.id, keptDetails(draft.details));
      const next = [...steps, step];
      for (const dropped of next.splice(0, next.length - MAX_STEPS_PER_SESSION_CARD)) details.delete(dropped.id);
      steps = Object.freeze(next);
      return true;
    },
    details(stepId) {
      return details.get(stepId) ?? null;
    },
  };
}

/** The id of the Subagent a finished Agent call launched, or null if the event isn't one. */
function launchedSubagentId(payload: Record<string, unknown>): string | null {
  if (payload.hook_event_name !== "PostToolUse" || !SUBAGENT_TOOLS.has(String(payload.tool_name))) return null;
  const response = payload.tool_response;
  return isRecord(response) && typeof response.agentId === "string" && response.agentId ? response.agentId : null;
}

/** The tools that launch a Subagent. Agent, or Task in older versions of Claude Code. */
const SUBAGENT_TOOLS = new Set(["Agent", "Task"]);

/** The Step an event describes, before it's given an id, or null if it describes none. */
function describeStep(
  payload: Record<string, unknown>,
  subagent: Subagent | null,
): { step: Omit<Step, "id" | "revision">; details: StepDetails } | null {
  switch (payload.hook_event_name) {
    case "PostToolUse":
    case "PostToolUseFailure": {
      const failed = payload.hook_event_name === "PostToolUseFailure";
      const name = typeof payload.tool_name === "string" ? payload.tool_name : "";
      return {
        step: {
          kind: "tool",
          name,
          summary: toolSummary(name, payload.tool_input, payload.cwd),
          outcome: failed ? "failed" : "succeeded",
          subagent,
        },
        details: {
          input: payload.tool_input ?? null,
          result: (failed ? payload.error : withoutWholeFiles(name, payload.tool_response)) ?? null,
        },
      };
    }
    case "SubagentStart":
    case "SubagentStop": {
      if (!subagent) return null;
      const start = payload.hook_event_name === "SubagentStart";
      const message = start ? null : (payload.last_assistant_message ?? null);
      return {
        step: {
          kind: start ? "subagent-start" : "subagent-stop",
          name: subagent.type,
          summary: typeof message === "string" ? oneLine(message) : "",
          outcome: "succeeded",
          subagent,
        },
        details: { input: null, result: message },
      };
    }
    default:
      return null;
  }
}

/**
 * The fields of a file-editing tool's result that repeat a whole file: `originalFile`, the file
 * before the change, and for Write, `content`, the file it wrote, which is in its input already.
 */
const WHOLE_FILE_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["Edit", ["originalFile"]],
  ["MultiEdit", ["originalFile"]],
  ["Write", ["originalFile", "content"]],
]);

/**
 * A tool's result, without the copies of whole files that file-editing tools send back. Nobody
 * reads a whole file in a Step's details, and the change itself is in the rest.
 */
function withoutWholeFiles(toolName: string, response: unknown): unknown {
  const fields = WHOLE_FILE_FIELDS.get(toolName);
  if (!fields || !isRecord(response)) return response;
  return Object.fromEntries(Object.entries(response).filter(([key]) => !fields.includes(key)));
}

/** The input field each tool's summary comes from. Other tools use the first text in their input. */
const SUMMARY_FIELD: ReadonlyMap<string, string> = new Map([
  ["Bash", "command"],
  ["PowerShell", "command"],
  ["Grep", "pattern"],
  ["Glob", "pattern"],
  ["Agent", "description"],
  ["Task", "description"],
  ["Skill", "skill"],
  ["WebFetch", "url"],
  ["WebSearch", "query"],
]);

/** Tools whose summary is a file path, shown relative to the Session's folder when inside it. */
const PATH_FIELD: ReadonlyMap<string, string> = new Map([
  ["Read", "file_path"],
  ["Write", "file_path"],
  ["Edit", "file_path"],
  ["MultiEdit", "file_path"],
  ["NotebookEdit", "notebook_path"],
]);

/** The one-line summary of a tool call, such as its command or file path. Empty if nothing fits. */
export function toolSummary(toolName: string, toolInput: unknown, cwd: unknown): string {
  return oneLine(summarySource(toolName, isRecord(toolInput) ? toolInput : {}, cwd));
}

function summarySource(toolName: string, input: Record<string, unknown>, cwd: unknown): string {
  const pathField = PATH_FIELD.get(toolName);
  if (pathField) return typeof input[pathField] === "string" ? relativeTo(cwd, input[pathField]) : "";

  const field = SUMMARY_FIELD.get(toolName);
  if (field) return typeof input[field] === "string" ? input[field] : "";

  if (toolName === "AskUserQuestion" && Array.isArray(input.questions)) {
    const first: unknown = input.questions[0];
    return isRecord(first) && typeof first.question === "string" ? first.question : "";
  }

  return Object.values(input).find((value): value is string => typeof value === "string") ?? "";
}

/** `filePath` relative to `cwd` if it's inside it, otherwise unchanged. Windows paths compare without case. */
function relativeTo(cwd: unknown, filePath: string): string {
  if (typeof cwd !== "string" || !cwd) return filePath;
  const folder = cwd.replace(/[\\/]+$/, "");
  const windows = /^[a-z]:/i.test(folder);
  const head = filePath.slice(0, folder.length);
  const sameFolder = windows ? head.toLowerCase() === folder.toLowerCase() : head === folder;
  const separator = filePath[folder.length];
  if (!sameFolder || (separator !== "/" && separator !== "\\")) return filePath;
  return filePath.slice(folder.length + 1) || filePath;
}

/** Whitespace collapsed to single spaces, cut to SUMMARY_LENGTH characters. */
function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  if (chars.length <= SUMMARY_LENGTH) return line;
  return chars.slice(0, SUMMARY_LENGTH - 1).join("").trimEnd() + "…";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Text in a Step's details longer than twice this keeps only this much of its start and of its end.
 * The overlay is for a quick look: the start shows what a command or file begins with, the end
 * shows how output finished (test summaries, the final error). A few boxfuls at most: nobody reads
 * thousands of characters there. The whole text is in VS Code.
 */
const DETAIL_TEXT_KEPT_EACH_END = 500;

/** Values nested deeper than this in a Step's details are replaced, so walking them stays bounded. */
const MAX_DETAIL_DEPTH = 100;

/** A note of what was left out, marked so the overlay can set it apart (see LEFT_OUT_MARK). */
const leftOutNote = (words: string) => `${LEFT_OUT_MARK}${words}${LEFT_OUT_MARK}`;

const TOO_DEEP = leftOutNote("… nested too deeply to show …");

/** What the core keeps of a Step's details: long text shortened, very deep nesting cut off. */
function keptDetails({ input, result }: StepDetails): StepDetails {
  return { input: keptValue(input, 0), result: keptValue(result, 0) };
}

/**
 * A value as the core keeps it for showing: long text shortened, very deep nesting cut off, and
 * any LEFT_OUT_MARK in its text or keys replaced, so only the core's own notes carry one.
 */
export function keptValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return keptText(withoutMarks(value));
  if (typeof value !== "object" || value === null) return value;
  if (depth >= MAX_DETAIL_DEPTH) return TOO_DEEP;
  if (Array.isArray(value)) return value.map((item) => keptValue(item, depth + 1));
  const entries = Object.entries(value);
  const keys = keysWithoutMarks(entries.map(([key]) => key));
  // Object.fromEntries defines own properties, so a "__proto__" key from JSON stays a plain key.
  return Object.fromEntries(entries.map(([, item], i) => [keys[i]!, keptValue(item, depth + 1)]));
}

const withoutMarks = (text: string) => text.replaceAll(LEFT_OUT_MARK, LEFT_OUT_MARK_STAND_IN);

/**
 * An object's keys with any LEFT_OUT_MARK replaced, still all different, so no field is lost. Keys
 * with no mark keep their names. A key that would then match another gets a number, 2 and up. The
 * next number to try is kept for each name, so even thousands of keys that come out alike, as a
 * tool's result could send on purpose, are numbered in one pass: the core runs in Electron's main
 * process, where a slow loop would hold up every Session.
 */
function keysWithoutMarks(keys: readonly string[]): string[] {
  const taken = new Set(keys);
  const nextNumber = new Map<string, number>();
  return keys.map((key) => {
    if (!key.includes(LEFT_OUT_MARK)) return key;
    const name = withoutMarks(key);
    let renamed = name;
    if (taken.has(renamed)) {
      let number = nextNumber.get(name) ?? 2;
      while (taken.has((renamed = `${name}${number}`))) number++;
      nextNumber.set(name, number + 1);
    }
    taken.add(renamed);
    return renamed;
  });
}

/**
 * `text` unchanged if it's short, otherwise its start and end with a note of what was left out
 * between, on a line of its own. Each cut falls at a line break if one is near, so lines stay whole.
 */
function keptText(text: string): string {
  const keep = DETAIL_TEXT_KEPT_EACH_END;
  if (text.length <= 2 * keep) return text;

  const lastBreak = text.lastIndexOf("\n", keep - 1);
  let headEnd = lastBreak >= keep / 2 ? lastBreak : keep;
  if (headEnd === keep && isHighSurrogate(text.charCodeAt(headEnd - 1))) headEnd--;

  const tailFrom = text.length - keep;
  const firstBreak = text.indexOf("\n", tailFrom);
  let tailStart = firstBreak !== -1 && firstBreak < tailFrom + keep / 2 ? firstBreak + 1 : tailFrom;
  if (tailStart === tailFrom && isLowSurrogate(text.charCodeAt(tailStart))) tailStart++;

  const omitted = (tailStart - headEnd).toLocaleString("en-US");
  // The line breaks around the words are the note's own, inside its marks.
  return `${text.slice(0, headEnd)}${leftOutNote(`\n… ${omitted} characters not shown …\n`)}${text.slice(tailStart)}`;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
