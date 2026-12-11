// The overlay core's "Out" face: the Buddy snapshot the renderer draws from.
// Terms follow GLOSSARY.md.

export type SessionState = "working" | "needs-you" | "idle" | "ended";

export interface BuddyLabel {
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

/** A Subagent that took Steps on its parent Session's Buddy. */
export interface Subagent {
  /** Claude Code's `agent_id` for it. */
  id: string;
  /** Its `agent_type`, such as "general-purpose". Empty if Claude Code didn't say. */
  type: string;
}

export interface Step {
  /** Unique within its Buddy, and increasing in the order the Buddy's Steps were recorded. */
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
 * A Step's input and result, which the snapshot leaves out to stay small. Text longer than 10,000
 * characters keeps its first and last 5,000, and nesting deeper than 100 levels is cut off.
 */
export interface StepDetails {
  /** The tool's input as Claude Code sent it, or null for a Subagent Step. */
  input: unknown;
  /** The tool's response, a failed call's error, or a Subagent's last message. Null if there is none. */
  result: unknown;
}

export interface Buddy {
  sessionId: string;
  label: BuddyLabel;
  /** A colour from the fixed palette, stable for the Session's lifetime. */
  colour: string;
  state: SessionState;
  /** The Session's latest Steps, oldest first, at most 200 of them. */
  steps: readonly Step[];
}

/** Buddies in the order their Sessions were first seen. */
export type BuddySnapshot = readonly Buddy[];
