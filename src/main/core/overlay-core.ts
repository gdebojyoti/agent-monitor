// The overlay core: everything except drawing. It has no Electron imports, so
// tests run it in plain Node through its public faces:
// - In: the authenticated loopback HTTP endpoint that Claude Code's hooks post to.
// - Out: a subscribable Session Card snapshot.
// Nothing about Sessions is written to disk.
import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type {
  SessionCard,
  SessionCardSnapshot,
  Hold,
  PermissionAnswer,
  QuestionAnswer,
  SessionState,
  StepDetails,
  Subagent,
} from "../../shared/session-card";
import { folderName, promptSnippet } from "./label";
import { describePermissionUpdates } from "./permission-updates";
import { answersFor, askedQuestions, parseQuestions, QUESTION_TOOL } from "./questions";
import { createStepLog, keptValue, toolSummary, type StepLog } from "./steps";

export const SECRET_HEADER = "x-agent-monitor-secret";

/**
 * How long a permission prompt or question is Held before it Falls through. VS Code shows its own
 * prompt or question throughout, so this is how long the overlay's buttons stay live. Both come
 * through the PermissionRequest hook, whose `timeout` in the README is this plus 10 seconds
 * (ADR 0002): change both together.
 */
export const HOLD_MS = 50_000;

/** Session Card colours, handed out in turn as Sessions are first seen. */
export const SESSION_CARD_PALETTE: readonly string[] = [
  "#88b3f0", // cornflower
  "#65d0dc", // sky
  "#e6c2ad", // peach
  "#9192f3", // violet
  "#c76ac0", // magenta
  "#e4c1fd", // orchid
  "#91e5ca", // mint
  "#e7ebf3", // pearl
];

/**
 * The Session state each event moves a Session Card to (spec #1, "Session state model").
 * A Map, so an event name such as "constructor" finds nothing rather than an Object property.
 */
const STATE_AFTER: ReadonlyMap<string, SessionState> = new Map([
  ["SessionStart", "idle"],
  ["UserPromptSubmit", "working"],
  ["PostToolUse", "working"],
  ["PostToolUseFailure", "working"],
  ["Stop", "idle"],
  ["SessionEnd", "ended"],
]);

/**
 * A Session Card first seen on an event that sets no state (a Subagent or Notification
 * event, say) belongs to a Session that is partway through a turn.
 */
const STATE_WHEN_FIRST_SEEN_MIDWAY: SessionState = "working";

/**
 * SessionStart sources that begin a Session with no prompts yet. A Session
 * first seen on any other SessionStart (resume, compact) or event is partway
 * through, so its first prompt can't be known.
 */
const FRESH_SESSION_SOURCES = new Set(["startup", "clear"]);

/**
 * SessionEnd reasons that remove the Session Card, because a new Session replaces the one that
 * ended (/clear, or resuming another conversation). Other Ended Session Cards stay until Dismissed.
 */
const REPLACED_SESSION_REASONS = new Set(["clear", "resume"]);

/**
 * A permission prompt or question the core is Holding, that has fallen through to VS Code, or that was
 * answered in the overlay and whose tool call hasn't finished yet.
 */
interface HoldRecord {
  hold: Hold;
  session: SessionRecord;
  /** The tool's name and input exactly as sent, to recognise the tool call's PostToolUse by. */
  toolName: string;
  toolInput: unknown;
  /** The request's `permission_suggestions`, which Always allow passes back. Empty for a question. */
  suggestions: unknown[];
  /** Answers the hook's request. Null once it has been answered. */
  respond: ((body: string) => void) | null;
  /** Ends the Hold when it expires. */
  timer: ReturnType<typeof setTimeout> | null;
}

interface SessionRecord {
  card: SessionCard;
  /** The first `cwd` the Session's events gave, whose VS Code window jump back brings forward. Empty until then. */
  cwd: string;
  /** The state the Session's events set. The Session Card shows Needs you instead while it has Holds. */
  eventState: SessionState;
  /** Permission prompts and questions waiting on the user, oldest first. */
  holds: HoldRecord[];
  /** Holds answered in the overlay whose tool calls haven't finished yet, in the order they were answered. */
  answeredHolds: HoldRecord[];
  /** True until the first prompt with text of its own, for Sessions seen from their start. */
  awaitingFirstPrompt: boolean;
  /** Subagents whose SubagentStart was seen and whose SubagentStop hasn't been, by id. */
  runningSubagents: Map<string, Subagent>;
  steps: StepLog;
  /** Whether the user has Dismissed the Session Card. It's left out of the snapshot until the Session's next event. */
  dismissed: boolean;
}

/** One accepted event, for diagnosing what Claude Code sends and in which order. */
export interface DebugEntry {
  event: string;
  sessionId: string;
  /** SessionStart's `source`. */
  source?: string;
  /** SessionEnd's `reason`. */
  reason?: string;
  agentId?: string;
  /**
   * The Session Card's state after the event, "removed" if the event removed it, or "ignored" if it
   * changed nothing.
   */
  outcome: SessionState | "removed" | "ignored";
}

/** Brings a Session back up in VS Code. Injected, so tests never launch VS Code. */
export interface VsCodeOpener {
  /** Brings forward the VS Code window that has this folder open (`code <cwd>`). Resolves once it has finished. */
  openWindow(cwd: string): Promise<void>;
  /** Opens a `vscode://` link, which goes to whichever VS Code window is in front. */
  openSessionLink(url: string): Promise<void>;
}

export interface OverlayCoreOptions {
  /** The shared secret every hook request must carry in the `x-agent-monitor-secret` header. */
  secret: string;
  opener: VsCodeOpener;
  /** Called with a description of every accepted event, in the order it arrived. */
  debug?: (entry: DebugEntry) => void;
}

export interface OverlayCore {
  /** Starts listening on 127.0.0.1. Pass 0 for a random port. Resolves to the port in use. */
  listen(port: number): Promise<number>;
  close(): Promise<void>;
  getSessionCards(): SessionCardSnapshot;
  /**
   * A Step's input and result, which the snapshot leaves out so it stays small.
   * Null if the Session or the Step isn't known, or the Step was dropped to keep the Session Card's last 200.
   */
  getStepDetails(sessionId: string, stepId: number): StepDetails | null;
  /**
   * Answers a held permission prompt. The Session Card goes back to Working, or to Idle after Deny, which
   * ends Claude's turn as No does in VS Code (unless other prompts still wait). Returns false, changing
   * nothing, if the Hold isn't held any more (answered, fallen through or cleared), or for Always
   * allow on a Hold that can't offer it.
   */
  answerPermission(holdId: number, answer: PermissionAnswer): boolean;
  /**
   * Answers a held question, with one answer for each of its questions, in order. The Session Card goes
   * back to Working (unless other prompts still wait). Returns false, changing nothing, if the Hold
   * isn't a question still held, or the answers don't fit its questions.
   */
  answerQuestion(holdId: number, answers: readonly QuestionAnswer[]): boolean;
  /**
   * Dismisses a Session Card: it's left out of the snapshot until its Session's next event. An Ended
   * Session's Card is forgotten, Steps and all. Returns false, changing nothing, for a Session it
   * doesn't know.
   */
  dismiss(sessionId: string): boolean;
  /**
   * Jumps back to a Session in VS Code: brings its folder's window forward, then opens its tab.
   * Jump backs asked for while one is running wait their turn. Never rejects.
   */
  jumpBack(sessionId: string): Promise<void>;
  /** Calls the listener with the new snapshot after every change. Returns an unsubscribe function. */
  subscribe(listener: (snapshot: SessionCardSnapshot) => void): () => void;
}

/** Tool results can be large (a PostToolUse for a big Read), but not this large. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

type HookPayload = Record<string, unknown> & { session_id: string; hook_event_name: string };

/** A hook payload, or null if the body isn't a JSON object naming a Session and an event. */
function parsePayload(raw: string): HookPayload | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const payload = value as Record<string, unknown>;
  if (typeof payload.session_id !== "string" || payload.session_id === "") return null;
  if (typeof payload.hook_event_name !== "string") return null;
  return payload as HookPayload;
}

function freezeSessionCard(card: SessionCard): SessionCard {
  Object.freeze(card.label);
  Object.freeze(card.holds);
  return Object.freeze(card);
}

/** Past this depth, two tool inputs are taken to differ, so comparing them stays bounded. */
const MAX_COMPARE_DEPTH = 100;

/** Whether two values parsed from JSON are the same, whatever order their objects' fields come in. */
function sameJson(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (depth >= MAX_COMPARE_DEPTH || Array.isArray(a) !== Array.isArray(b)) return false;
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const keys = Object.keys(aRecord);
  if (keys.length !== Object.keys(bRecord).length) return false;
  return keys.every((key) => Object.hasOwn(bRecord, key) && sameJson(aRecord[key], bRecord[key], depth + 1));
}

/**
 * Whether a finished tool call is the one a Hold was for. A PermissionRequest has no tool_use_id, so
 * the call is recognised by who asked (the Session itself or one of its Subagents), the tool's name
 * and its input: for a question, the questions it asked, as its PostToolUse adds the answers to its
 * input.
 */
function isSameCall(record: HoldRecord, finished: HookPayload, subagentId: string | null): boolean {
  if ((record.hold.subagent?.id ?? null) !== subagentId || record.toolName !== finished.tool_name) return false;
  return record.toolName === QUESTION_TOOL
    ? sameJson(askedQuestions(record.toolInput), askedQuestions(finished.tool_input))
    : sameJson(record.toolInput, finished.tool_input);
}

/** The response that gives no decision, so Claude Code carries on as if the overlay weren't there. */
const NO_DECISION = "";

const DENIED_MESSAGE = "The user denied this in Agent Monitor.";

/** The PermissionRequest hook output for the user's answer. */
function permissionDecision(answer: PermissionAnswer, suggestions: unknown[]): string {
  const decision = {
    allow: { behavior: "allow" },
    // Like No in VS Code, Deny ends Claude's turn. The message tells Claude that the user said no,
    // so it doesn't take the denial for a fault in the hook.
    deny: { behavior: "deny", message: DENIED_MESSAGE, interrupt: true },
    // Claude Code takes its own suggestions back as updatedPermissions unchanged.
    "always-allow": { behavior: "allow", updatedPermissions: suggestions },
  }[answer];
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
}

/** What the debug log says about an event. Never includes the prompt or tool data. */
function describeEvent(payload: HookPayload, outcome: DebugEntry["outcome"]): DebugEntry {
  const entry: DebugEntry = { event: payload.hook_event_name, sessionId: payload.session_id, outcome };
  if (typeof payload.source === "string") entry.source = payload.source;
  if (typeof payload.reason === "string") entry.reason = payload.reason;
  if (typeof payload.agent_id === "string") entry.agentId = payload.agent_id;
  return entry;
}

/**
 * The Claude Code extension's link to one Session's tab. Undocumented: found in the extension's code
 * (version 2.1.341), so it may stop working after an update.
 */
function sessionLink(sessionId: string): string {
  return `vscode://anthropic.claude-code/open?session=${encodeURIComponent(sessionId)}`;
}

export function createOverlayCore({ secret, opener, debug }: OverlayCoreOptions): OverlayCore {
  const sessions = new Map<string, SessionRecord>();
  const listeners = new Set<(snapshot: SessionCardSnapshot) => void>();
  let sessionsSeen = 0;
  let snapshot: SessionCardSnapshot = Object.freeze([]);

  let holdsMade = 0;
  let stepsMade = 0;

  /**
   * Applies an event to its Session's Card. Returns the Session Card's state after it, "removed" or "ignored", and
   * the Hold the event started, if it Holds. That Hold's request is answered when the Hold ends;
   * any other gets an immediate empty 200.
   */
  function handleEvent(payload: HookPayload): { outcome: DebugEntry["outcome"]; hold: HoldRecord | null } {
    const { session_id: sessionId, hook_event_name: event } = payload;
    // Events from a Subagent carry its `agent_id`, and belong to its parent Session's Card.
    const subagentId = typeof payload.agent_id === "string" && payload.agent_id !== "" ? payload.agent_id : null;
    let session = sessions.get(sessionId);
    const runningSubagent = subagentId ? session?.runningSubagents.get(subagentId) : undefined;

    const ignored = { outcome: "ignored", hold: null } as const;
    // Claude Code sends a SubagentStop with no SubagentStart after every Stop. It isn't a Subagent.
    if (event === "SubagentStop" && !runningSubagent) return ignored;
    // A Session first seen as it ends will never do anything, so its Session Card would only be clutter.
    // The VS Code extension sends this for a Session that was opened but never prompted.
    if (event === "SessionEnd" && !session) return ignored;

    if (!session) {
      session = {
        card: {
          sessionId,
          label: { folder: folderName(payload.cwd), prompt: null },
          colour: SESSION_CARD_PALETTE[sessionsSeen++ % SESSION_CARD_PALETTE.length]!,
          state: STATE_WHEN_FIRST_SEEN_MIDWAY,
          steps: [],
          holds: [],
        },
        cwd: "",
        eventState: STATE_WHEN_FIRST_SEEN_MIDWAY,
        holds: [],
        answeredHolds: [],
        awaitingFirstPrompt:
          event === "SessionStart" && typeof payload.source === "string" && FRESH_SESSION_SOURCES.has(payload.source),
        runningSubagents: new Map(),
        steps: createStepLog(() => ++stepsMade),
        dismissed: false,
      };
      sessions.set(sessionId, session);
    }
    // Anything new the Session does brings its Dismissed Session Card back, so no activity is missed.
    session.dismissed = false;
    // Later events can come from a folder Claude moved into, which may have no window of its own.
    if (!session.cwd && typeof payload.cwd === "string") session.cwd = payload.cwd;
    const subagent: Subagent | null = subagentId
      ? (runningSubagent ?? { id: subagentId, type: typeof payload.agent_type === "string" ? payload.agent_type : "" })
      : null;
    if (event === "SubagentStart" && subagent) session.runningSubagents.set(subagent.id, subagent);
    if (event === "SubagentStop" && subagent) session.runningSubagents.delete(subagent.id);

    let card = session.card;
    if (event === "UserPromptSubmit" && session.awaitingFirstPrompt) {
      const prompt = promptSnippet(payload.prompt);
      if (prompt) {
        session.awaitingFirstPrompt = false;
        card = { ...card, label: { ...card.label, prompt } };
      }
    }
    if (session.steps.record(payload, subagent)) card = { ...card, steps: session.steps.steps };
    session.card = card;
    const state = STATE_AFTER.get(event);
    if (state) session.eventState = state;

    // A finished tool call that wasn't answered in the overlay ends its Hold: it was answered in
    // VS Code, during the Hold or after it. Calls answered in the overlay are matched first, so one
    // finishing doesn't end the Hold of an identical call that still waits.
    if (event === "PostToolUse" || event === "PostToolUseFailure") {
      const isFinishedCall = (h: HoldRecord) => isSameCall(h, payload, subagentId);
      const answeredHere = session.answeredHolds.find(isFinishedCall);
      if (answeredHere) {
        session.answeredHolds = session.answeredHolds.filter((h) => h !== answeredHere);
      } else {
        const answeredInVsCode = session.holds.find(isFinishedCall);
        if (answeredInVsCode) endHold(answeredInVsCode, NO_DECISION);
      }
    }
    // Deny in VS Code sends no event, so a prompt can only be known to be over once the Session
    // moves on.
    if (event === "UserPromptSubmit" || event === "SessionEnd") {
      for (const record of session.holds) endHold(record, NO_DECISION);
      // A call answered in the overlay never finishes if the user interrupts it.
      session.answeredHolds = [];
    }
    if (event === "SessionEnd" && typeof payload.reason === "string" && REPLACED_SESSION_REASONS.has(payload.reason)) {
      sessions.delete(sessionId);
      publish();
      return { outcome: "removed", hold: null };
    }

    // A question (AskUserQuestion) comes as a PermissionRequest too, and VS Code shows it at the
    // same time, as it does a permission prompt.
    const hold =
      event !== "PermissionRequest"
        ? null
        : payload.tool_name === QUESTION_TOOL
          ? newQuestionHold(session, payload, subagent)
          : newHold(session, payload, subagent);
    if (hold) {
      session.holds.push(hold);
      holdsById.set(hold.hold.id, hold);
    }

    refreshSessionCard(session);
    publish();
    return { outcome: session.card.state, hold };
  }

  /** Holds that haven't ended yet, held or fallen through, by id. */
  const holdsById = new Map<number, HoldRecord>();

  /**
   * When a new Hold starts and Falls through, for the overlay's countdown. Its timer starts as its
   * request is taken on, straight after this.
   */
  function newHoldTimes() {
    const heldSince = Date.now();
    return { heldSince, heldUntil: heldSince + HOLD_MS };
  }

  function newHold(session: SessionRecord, payload: HookPayload, subagent: Subagent | null): HoldRecord {
    const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
    const suggestions = Array.isArray(payload.permission_suggestions) ? payload.permission_suggestions : [];
    const shownInput = keptValue(payload.tool_input ?? null);
    return {
      session,
      suggestions,
      hold: Object.freeze({
        kind: "permission",
        id: ++holdsMade,
        toolName,
        summary: toolSummary(toolName, payload.tool_input, payload.cwd),
        cwd: typeof payload.cwd === "string" ? payload.cwd : "",
        input: shownInput,
        // Long text is cut and deep nesting replaced; either way it no longer equals what was sent.
        inputShortened: !sameJson(shownInput, payload.tool_input ?? null),
        alwaysAllow: Object.freeze(describePermissionUpdates(suggestions)),
        status: "held",
        ...newHoldTimes(),
        subagent,
      }),
      toolName,
      toolInput: payload.tool_input,
      respond: null,
      timer: null,
    };
  }

  /** A Hold for a question, or null if the question can't be shown and answered here. */
  function newQuestionHold(session: SessionRecord, payload: HookPayload, subagent: Subagent | null): HoldRecord | null {
    const questions = parseQuestions(payload.tool_input);
    if (!questions) return null;
    return {
      session,
      suggestions: [],
      hold: Object.freeze({ kind: "question", id: ++holdsMade, questions, status: "held", ...newHoldTimes(), subagent }),
      toolName: QUESTION_TOOL,
      toolInput: payload.tool_input,
      respond: null,
      timer: null,
    };
  }

  /** Starts Holding: `respond` answers the hook's request, now or when the Hold ends. */
  function startHolding(record: HoldRecord, respond: (body: string) => void) {
    record.respond = respond;
    record.timer = setTimeout(() => fallThrough(record), HOLD_MS);
  }

  /**
   * Stops Holding without a decision, so VS Code's own prompt is the only one left. The Session Card
   * keeps the prompt, without buttons, until the Session moves on.
   */
  function fallThrough(record: HoldRecord) {
    if (!record.respond) return;
    answerRequest(record, NO_DECISION);
    record.hold = Object.freeze({ ...record.hold, status: "fallen-through" });
    refreshSessionCard(record.session);
    publish();
  }

  /** Answers the hook's request with `body`, if it's still open. */
  function answerRequest(record: HoldRecord, body: string) {
    if (record.timer) clearTimeout(record.timer);
    record.timer = null;
    const respond = record.respond;
    record.respond = null;
    respond?.(body);
  }

  /** Removes a Hold from its Session Card, answering its request with `body` if it's still open. */
  function endHold(record: HoldRecord, body: string) {
    holdsById.delete(record.hold.id);
    const { session } = record;
    session.holds = session.holds.filter((h) => h !== record);
    answerRequest(record, body);
  }

  function answerPermission(holdId: number, answer: PermissionAnswer): boolean {
    const record = holdsById.get(holdId);
    if (!record || !record.respond || record.hold.kind !== "permission") return false;
    if (answer === "always-allow" && record.suggestions.length === 0) return false;
    endHold(record, permissionDecision(answer, record.suggestions));
    // A denied call never runs, so it never finishes.
    if (answer !== "deny") record.session.answeredHolds.push(record);
    // Deny ends Claude's turn without a Stop, so nothing else would take the Session Card out of Working.
    record.session.eventState = answer === "deny" ? "idle" : "working";
    refreshSessionCard(record.session);
    publish();
    return true;
  }

  function answerQuestion(holdId: number, answers: readonly QuestionAnswer[]): boolean {
    const record = holdsById.get(holdId);
    if (!record || !record.respond || record.hold.kind !== "question") return false;
    const answerMap = answersFor(record.hold.questions, answers);
    if (!answerMap) return false;
    // The call's input goes back whole, with the answers added. It's an object: its questions were read from it.
    const updatedInput = { ...(record.toolInput as Record<string, unknown>), answers: answerMap };
    const decision = { behavior: "allow", updatedInput };
    endHold(record, JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }));
    record.session.answeredHolds.push(record);
    record.session.eventState = "working";
    refreshSessionCard(record.session);
    publish();
    return true;
  }

  function dismiss(sessionId: string): boolean {
    const session = sessions.get(sessionId);
    if (!session) return false;
    // An Ended Session does nothing new unless its conversation is resumed, which reuses its session ID.
    // That shows as a new Session Card, as it does after /clear, so the old one's Steps can go.
    if (session.card.state === "ended") sessions.delete(sessionId);
    else session.dismissed = true;
    publish();
    return true;
  }

  /** Settles when the last jump back asked for has finished. */
  let jumpsDone: Promise<void> = Promise.resolve();

  /**
   * Jump backs run one at a time. Otherwise a second Session's window could come forward before the
   * first Session's link opens, and the link would start an empty Session in that window.
   */
  function jumpBack(sessionId: string): Promise<void> {
    // jumpOnce never rejects, so one failed jump back doesn't stop the next.
    jumpsDone = jumpsDone.then(() => jumpOnce(sessionId));
    return jumpsDone;
  }

  async function jumpOnce(sessionId: string): Promise<void> {
    const session = sessions.get(sessionId);
    // Without the folder, no window can be brought forward, and the link would open in whichever is in front.
    if (!session?.cwd) return;
    // The link goes to whichever VS Code window is in front, so the Session's window comes first.
    // Opened in another folder's window, the link starts an empty new Session there.
    try {
      await opener.openWindow(session.cwd);
    } catch (error) {
      console.error("Agent Monitor: couldn't bring the Session's VS Code window forward", error);
      return;
    }
    try {
      await opener.openSessionLink(sessionLink(sessionId));
    } catch (error) {
      // The link is undocumented, so it may stop working after an extension update. The window
      // has already come forward, which is the most jump back can still do.
      console.error("Agent Monitor: couldn't open the Session's tab in VS Code", error);
    }
  }

  /** Brings the Session Card's state and Holds up to date with the Session's. */
  function refreshSessionCard(session: SessionRecord) {
    session.card = freezeSessionCard({
      ...session.card,
      state: session.holds.length > 0 ? "needs-you" : session.eventState,
      holds: session.holds.map((h) => h.hold),
    });
  }

  function publish() {
    const cards = [...sessions.values()].filter((s) => !s.dismissed).map((s) => s.card);
    // Session Cards that need the user go first. The sort is stable, so each group keeps its order.
    cards.sort((a, b) => Number(b.state === "needs-you") - Number(a.state === "needs-you"));
    snapshot = Object.freeze(cards);
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        console.error("Agent Monitor: a Session Card snapshot subscriber threw", error);
      }
    }
  }

  const expectedSecret = Buffer.from(secret, "utf8");

  function isAuthorised(req: http.IncomingMessage) {
    const given = req.headers[SECRET_HEADER];
    if (typeof given !== "string") return false;
    const givenBytes = Buffer.from(given, "utf8");
    return givenBytes.length === expectedSecret.length && timingSafeEqual(givenBytes, expectedSecret);
  }

  const server = http.createServer((req, res) => {
    const reply = (status: number, body = "") => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(status, body ? { Connection: "close", "Content-Type": "application/json" } : { Connection: "close" });
      res.end(body);
    };
    if (!isAuthorised(req)) return reply(401);
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    if (req.method !== "POST" || !(pathname === "/hooks" || pathname.startsWith("/hooks/"))) {
      return reply(404);
    }

    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reply(413);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const payload = parsePayload(Buffer.concat(chunks).toString("utf8"));
      if (!payload) return reply(400);
      let result: ReturnType<typeof handleEvent>;
      try {
        result = handleEvent(payload);
      } catch (error) {
        // An event that can't be applied fails only its own request, never the whole overlay.
        console.error("Agent Monitor: couldn't apply a hook event", error);
        return reply(500);
      }
      debug?.(describeEvent(payload, result.outcome));
      if (!result.hold) return reply(200);
      const record = result.hold;
      startHolding(record, (body) => reply(200, body));
      // If the hook stops waiting before the Hold ends (its own timeout, the backstop, ran out, say),
      // the overlay's answer can't reach the Session any more. Only VS Code can answer now.
      res.on("close", () => fallThrough(record));
    });
  });

  return {
    listen(port) {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
      });
    },
    close() {
      for (const record of holdsById.values()) if (record.timer) clearTimeout(record.timer);
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
    getSessionCards() {
      return snapshot;
    },
    getStepDetails(sessionId, stepId) {
      return sessions.get(sessionId)?.steps.details(stepId) ?? null;
    },
    answerPermission,
    answerQuestion,
    dismiss,
    jumpBack,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
