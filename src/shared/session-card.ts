// The overlay core's "Out" face: the Session Card snapshot the renderer draws from.
// Terms follow GLOSSARY.md.

export type SessionState = "working" | "needs-you" | "idle" | "ended";

export interface SessionCardLabel {
  /** The folder name of the Session's `cwd`. */
  folder: string;
  /** The start of the Session's first prompt, or null if it hasn't been seen (or never will be). */
  prompt: string | null;
}

/**
 * What a Step records: a finished tool call, or a Subagent starting or stopping.
 * There's no "started" tool Step: PreToolUse isn't registered for ordinary tools (ADR 0002).
 */
export type StepKind = "tool" | "subagent-start" | "subagent-stop";

/** A Subagent that took Steps on its parent Session's Card. */
export interface Subagent {
  /** Claude Code's `agent_id` for it. */
  id: string;
  /** Its `agent_type`, such as "general-purpose". Empty if Claude Code didn't say. */
  type: string;
}

export interface Step {
  /**
   * Unique across all Session Cards, even one removed and recreated under the same session ID, and
   * increasing in the order Steps were recorded.
   */
  id: number;
  /**
   * Starts at 1 and goes up each time the Step is updated in place with new details, as a
   * Subagent's start Step is when the Agent call that launched it finishes.
   */
  revision: number;
  kind: StepKind;
  /** The tool's name for a tool Step, or the Subagent's type for a Subagent Step. */
  name: string;
  /** One line that suits the tool, such as the command or file path. Empty if there's nothing to show. */
  summary: string;
  /** Whether the tool call succeeded. Subagent Steps always succeed. */
  outcome: "succeeded" | "failed";
  /** The Subagent that took this Step, or null if the Session took it itself. */
  subagent: Subagent | null;
}

/**
 * Marks the start and end of each note the core puts in place of what it left out of a Step's
 * details or a prompt's input, such as "… 4,212 characters not shown …". The overlay sets apart
 * only what's between two of these, never text that merely reads like a note. A private-use
 * character, which the core replaces wherever it comes in text it's sent, so no tool's input or
 * result can pass for a note.
 */
export const LEFT_OUT_MARK = "";

/** What the core puts in place of a mark that came in text it was sent. */
export const LEFT_OUT_MARK_STAND_IN = "�";

/**
 * A Step's input and result, which the snapshot leaves out to stay small. Text longer than 1,000
 * characters keeps its first and last 500, and nesting deeper than 100 levels is cut off.
 */
export interface StepDetails {
  /** The tool's input as Claude Code sent it, or null for a Subagent Step. */
  input: unknown;
  /** The tool's response, a failed call's error, or a Subagent's last message. Null if there is none. */
  result: unknown;
}

/** What every Hold has, whether it's a permission prompt or a question. */
interface HoldBase {
  /** Unique across all Session Cards, permission prompts and questions alike. Names the Hold when answering it. */
  id: number;
  /**
   * While it's "held", the overlay keeps the Session's PermissionRequest open and can answer it.
   * Once the Hold expires it has "fallen-through": only VS Code can answer it, and it stays until
   * the Session moves on.
   */
  status: "held" | "fallen-through";
  /** When the Hold started and when it Falls through if not answered, in milliseconds since the epoch. */
  heldSince: number;
  heldUntil: number;
  /** The Subagent that asked, or null if the Session asked itself. */
  subagent: Subagent | null;
}

/** A permission prompt waiting on the user. */
export interface PermissionHold extends HoldBase {
  kind: "permission";
  toolName: string;
  /** One line that suits the tool, as for a Step. */
  summary: string;
  /** The folder the tool call would run in: the request's `cwd`. Empty if it wasn't sent. */
  cwd: string;
  /** The tool's input, with long text shortened as in a Step's details. */
  input: unknown;
  /** Whether `input` leaves part of the call out. Allow approves the whole call, not what's shown. */
  inputShortened: boolean;
  /**
   * What Always allow would change, one line per permission update Claude Code suggested, such as
   * "Allow PowerShell(npm --version) for this project (just you)". Empty when there were no
   * suggestions, and then Always allow isn't offered.
   */
  alwaysAllow: readonly string[];
}

export interface QuestionOption {
  label: string;
  /** Empty if Claude didn't give one. */
  description: string;
}

/** One question of an AskUserQuestion call, which can ask several at once. */
export interface Question {
  /** The question's text. The answer to it is keyed by this text. */
  question: string;
  /** A short tag for the question, such as "Colour". Empty if Claude didn't give one. */
  header: string;
  options: readonly QuestionOption[];
  /** Whether the user may choose several options rather than one. */
  multiSelect: boolean;
}

/**
 * A question waiting on the user (AskUserQuestion). It comes as a PermissionRequest, so it's Held
 * and falls through as a permission prompt does, and VS Code shows it at the same time.
 */
export interface QuestionHold extends HoldBase {
  kind: "question";
  /** All the questions of the call, answered together. */
  questions: readonly Question[];
}

/** A permission prompt or question waiting on the user. */
export type Hold = PermissionHold | QuestionHold;

/**
 * The user's answer to one question: the labels of the options chosen, and any text typed into
 * "Other" ("" for none). A single-select question takes one option or the text, not both.
 */
export interface QuestionAnswer {
  options: readonly string[];
  other: string;
}

/** The ways the user can answer a permission prompt in the overlay, in the order they're offered. */
export const PERMISSION_ANSWERS = ["allow", "always-allow", "deny"] as const;

export type PermissionAnswer = (typeof PERMISSION_ANSWERS)[number];

export interface SessionCard {
  sessionId: string;
  label: SessionCardLabel;
  /** A colour from the fixed palette, stable for the Session's lifetime. */
  colour: string;
  /** Needs you whenever the Session Card has a permission prompt or question, held or fallen through. */
  state: SessionState;
  /** The Session's latest Steps, oldest first, at most 200 of them. */
  steps: readonly Step[];
  /** The Session's permission prompts and questions waiting on the user, oldest first. */
  holds: readonly Hold[];
}

/**
 * Session Cards that need the user first, then the rest, each group in the order their Sessions were
 * first seen. Dismissed Session Cards are left out.
 */
export type SessionCardSnapshot = readonly SessionCard[];
