// The overlay core's "Out" face: the Buddy snapshot the renderer draws from.
// Terms follow GLOSSARY.md.

export type SessionState = "working" | "needs-you" | "idle" | "ended";

export interface BuddyLabel {
  /** The folder name of the Session's `cwd`. */
  folder: string;
  /** The start of the Session's first prompt, or null if it hasn't been seen (or never will be). */
  prompt: string | null;
}

export interface Buddy {
  sessionId: string;
  label: BuddyLabel;
  /** A colour from the fixed palette, stable for the Session's lifetime. */
  colour: string;
  state: SessionState;
}

/** Buddies in the order their Sessions were first seen. */
export type BuddySnapshot = readonly Buddy[];
