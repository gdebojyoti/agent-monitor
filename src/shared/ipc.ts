// The bridge between the Electron main process and the renderer.
import type { BuddySnapshot, PermissionAnswer, StepDetails } from "./buddy";

export const IPC = {
  /** renderer → main (invoke): the current Buddy snapshot. */
  getBuddies: "buddies:get",
  /** main → renderer: a new Buddy snapshot after every change. */
  buddiesChanged: "buddies:changed",
  /** renderer → main (invoke): one Step's input and result. */
  getStepDetails: "steps:get-details",
  /** renderer → main (invoke): the user's answer to a held permission prompt. */
  answerPermission: "holds:answer-permission",
  /** renderer → main: the height of the overlay's content, so the window fits it. */
  contentHeight: "overlay:content-height",
} as const;

/** What the preload script exposes to the renderer as `window.agentMonitor`. */
export interface AgentMonitorApi {
  getBuddies(): Promise<BuddySnapshot>;
  /** Calls the listener with every new snapshot. Returns an unsubscribe function. */
  onBuddies(listener: (snapshot: BuddySnapshot) => void): () => void;
  /** A Step's input and result, or null once the Step has been dropped. */
  getStepDetails(sessionId: string, stepId: number): Promise<StepDetails | null>;
  /** Answers a held permission prompt. False if it can't be answered any more. */
  answerPermission(holdId: number, answer: PermissionAnswer): Promise<boolean>;
  setContentHeight(height: number): void;
}
