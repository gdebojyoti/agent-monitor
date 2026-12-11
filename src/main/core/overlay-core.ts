// The overlay core: everything except drawing. It has no Electron imports, so
// tests run it in plain Node through its public faces:
// - In: the authenticated loopback HTTP endpoint that Claude Code's hooks post to.
// - Out: a subscribable Buddy snapshot.
// Nothing about Sessions is written to disk.
import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Buddy, BuddySnapshot, SessionState, StepDetails, Subagent } from "../../shared/buddy";
import { folderName, promptSnippet } from "./label";
import { createStepLog, type StepLog } from "./steps";

export const SECRET_HEADER = "x-agent-monitor-secret";

/** Buddy colours, handed out in turn as Sessions are first seen. */
export const BUDDY_PALETTE: readonly string[] = [
  "#f97316", // orange
  "#3b82f6", // blue
  "#22c55e", // green
  "#a855f7", // purple
  "#ec4899", // pink
  "#eab308", // yellow
  "#14b8a6", // teal
  "#ef4444", // red
];

/**
 * The Session state each event moves a Buddy to (spec #1, "Session state model").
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
 * A Buddy first seen on an event that sets no state (a Subagent or Notification
 * event, say) belongs to a Session that is partway through a turn.
 */
const STATE_WHEN_FIRST_SEEN_MIDWAY: SessionState = "working";

/**
 * SessionStart sources that begin a Session with no prompts yet. A Session
 * first seen on any other SessionStart (resume, compact) or event is partway
 * through, so its first prompt can't be known.
 */
const FRESH_SESSION_SOURCES = new Set(["startup", "clear"]);

interface SessionRecord {
  buddy: Buddy;
  /** True until the first prompt with text of its own, for Sessions seen from their start. */
  awaitingFirstPrompt: boolean;
  /** Subagents whose SubagentStart was seen and whose SubagentStop hasn't been, by id. */
  runningSubagents: Map<string, Subagent>;
  steps: StepLog;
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
  /** The Buddy's state after the event, or "ignored" if it changed nothing. */
  outcome: SessionState | "ignored";
}

export interface OverlayCoreOptions {
  /** The shared secret every hook request must carry in the `x-agent-monitor-secret` header. */
  secret: string;
  /** Called with a description of every accepted event, in the order it arrived. */
  debug?: (entry: DebugEntry) => void;
}

export interface OverlayCore {
  /** Starts listening on 127.0.0.1. Pass 0 for a random port. Resolves to the port in use. */
  listen(port: number): Promise<number>;
  close(): Promise<void>;
  getBuddies(): BuddySnapshot;
  /**
   * A Step's full input and result, which the snapshot leaves out so it stays small.
   * Null if the Session or the Step isn't known, or the Step was dropped to keep the Buddy's last 200.
   */
  getStepDetails(sessionId: string, stepId: number): StepDetails | null;
  /** Calls the listener with the new snapshot after every change. Returns an unsubscribe function. */
  subscribe(listener: (snapshot: BuddySnapshot) => void): () => void;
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

function freezeBuddy(buddy: Buddy): Buddy {
  Object.freeze(buddy.label);
  return Object.freeze(buddy);
}

/** What the debug log says about an event. Never includes the prompt or tool data. */
function describeEvent(payload: HookPayload, outcome: DebugEntry["outcome"]): DebugEntry {
  const entry: DebugEntry = { event: payload.hook_event_name, sessionId: payload.session_id, outcome };
  if (typeof payload.source === "string") entry.source = payload.source;
  if (typeof payload.reason === "string") entry.reason = payload.reason;
  if (typeof payload.agent_id === "string") entry.agentId = payload.agent_id;
  return entry;
}

export function createOverlayCore({ secret, debug }: OverlayCoreOptions): OverlayCore {
  const sessions = new Map<string, SessionRecord>();
  const listeners = new Set<(snapshot: BuddySnapshot) => void>();
  let sessionsSeen = 0;
  let snapshot: BuddySnapshot = Object.freeze([]);

  /** Applies an event to its Session's Buddy. Returns the Buddy's state after it, or "ignored". */
  function handleEvent(payload: HookPayload): DebugEntry["outcome"] {
    const { session_id: sessionId, hook_event_name: event } = payload;
    // Events from a Subagent carry its `agent_id`, and belong to its parent Session's Buddy.
    const subagentId = typeof payload.agent_id === "string" && payload.agent_id !== "" ? payload.agent_id : null;
    let session = sessions.get(sessionId);
    const runningSubagent = subagentId ? session?.runningSubagents.get(subagentId) : undefined;

    // Claude Code sends a SubagentStop with no SubagentStart after every Stop. It isn't a Subagent.
    if (event === "SubagentStop" && !runningSubagent) return "ignored";
    // A Session first seen as it ends will never do anything, so its Buddy would only be clutter.
    // The VS Code extension sends this for a Session that was opened but never prompted.
    if (event === "SessionEnd" && !session) return "ignored";

    if (!session) {
      session = {
        buddy: {
          sessionId,
          label: { folder: folderName(payload.cwd), prompt: null },
          colour: BUDDY_PALETTE[sessionsSeen++ % BUDDY_PALETTE.length]!,
          state: STATE_WHEN_FIRST_SEEN_MIDWAY,
          steps: [],
        },
        awaitingFirstPrompt:
          event === "SessionStart" && typeof payload.source === "string" && FRESH_SESSION_SOURCES.has(payload.source),
        runningSubagents: new Map(),
        steps: createStepLog(),
      };
      sessions.set(sessionId, session);
    }
    const subagent: Subagent | null = subagentId
      ? (runningSubagent ?? { id: subagentId, type: typeof payload.agent_type === "string" ? payload.agent_type : "" })
      : null;
    if (event === "SubagentStart" && subagent) session.runningSubagents.set(subagent.id, subagent);
    if (event === "SubagentStop" && subagent) session.runningSubagents.delete(subagent.id);

    let buddy = session.buddy;
    if (event === "UserPromptSubmit" && session.awaitingFirstPrompt) {
      const prompt = promptSnippet(payload.prompt);
      if (prompt) {
        session.awaitingFirstPrompt = false;
        buddy = { ...buddy, label: { ...buddy.label, prompt } };
      }
    }
    if (session.steps.record(payload, subagent)) buddy = { ...buddy, steps: session.steps.steps };
    const state = STATE_AFTER.get(event);
    if (state) buddy = { ...buddy, state };
    session.buddy = freezeBuddy(buddy);

    publish();
    return buddy.state;
  }

  function publish() {
    snapshot = Object.freeze([...sessions.values()].map((s) => s.buddy));
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        console.error("Agent Monitor: a Buddy snapshot subscriber threw", error);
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
    const reply = (status: number) => {
      res.writeHead(status, { Connection: "close" });
      res.end();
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
      let outcome: DebugEntry["outcome"];
      try {
        outcome = handleEvent(payload);
      } catch (error) {
        // An event that can't be applied fails only its own request, never the whole overlay.
        console.error("Agent Monitor: couldn't apply a hook event", error);
        return reply(500);
      }
      debug?.(describeEvent(payload, outcome));
      // Every event in this slice only reports, so it gets an immediate empty 200.
      reply(200);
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
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
    getBuddies() {
      return snapshot;
    },
    getStepDetails(sessionId, stepId) {
      return sessions.get(sessionId)?.steps.details(stepId) ?? null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
