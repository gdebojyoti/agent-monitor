// The bridge between the Electron main process and the renderer.
import type { SessionCardSnapshot, PermissionAnswer, QuestionAnswer, StepDetails } from "./session-card";

export const IPC = {
  /** renderer → main (invoke): the current Session Card snapshot. */
  getSessionCards: "session-cards:get",
  /** main → renderer: a new Session Card snapshot after every change. */
  sessionCardsChanged: "session-cards:changed",
  /** renderer → main (invoke): one Step's input and result. */
  getStepDetails: "steps:get-details",
  /** renderer → main (invoke): the user's answer to a held permission prompt. */
  answerPermission: "holds:answer-permission",
  /** renderer → main (invoke): the user's answers to a held question. */
  answerQuestion: "holds:answer-question",
  /** renderer → main (invoke): Dismiss a Session Card. */
  dismiss: "sessions:dismiss",
  /** renderer → main (invoke): jump back to a Session in VS Code. */
  jumpBack: "sessions:jump-back",
  /**
   * renderer → main (invoke): true when the user has clicked into a text field (a question's
   * "Other"), so the overlay may take keyboard focus; false when they're done with it.
   */
  keyboardFocus: "overlay:keyboard-focus",
  /**
   * renderer → main: true when the pointer is over a Session Card or the scrollbar, so the overlay
   * takes the click; false when it's over a transparent part, so the click goes to the window underneath.
   */
  pointerOverContent: "overlay:pointer-over-content",
  /** main → renderer: the user has shown the overlay again, so whatever is under the pointer may have changed. */
  overlayShown: "overlay:shown",
  /**
   * renderer → main (invoke): where the pointer is, in the page's coordinates, even if it isn't
   * moving; null when it isn't over the overlay or the overlay is hidden.
   */
  pointerPosition: "overlay:pointer-position",
  /** renderer → main: the height of the overlay's content, so the window fits it. */
  contentHeight: "overlay:content-height",
} as const;

/** What the preload script exposes to the renderer as `window.agentMonitor`. */
export interface AgentMonitorApi {
  getSessionCards(): Promise<SessionCardSnapshot>;
  /** Calls the listener with every new snapshot. Returns an unsubscribe function. */
  onSessionCards(listener: (snapshot: SessionCardSnapshot) => void): () => void;
  /** A Step's input and result, or null once the Step has been dropped. */
  getStepDetails(sessionId: string, stepId: number): Promise<StepDetails | null>;
  /** Answers a held permission prompt. False if it can't be answered any more. */
  answerPermission(holdId: number, answer: PermissionAnswer): Promise<boolean>;
  /** Answers a held question, one answer per question in order. False if it can't be answered any more. */
  answerQuestion(holdId: number, answers: readonly QuestionAnswer[]): Promise<boolean>;
  /** Hides a Session Card until its Session does anything new. False if the Session isn't known. */
  dismiss(sessionId: string): Promise<boolean>;
  /** Brings the Session's VS Code window forward and opens its tab. Resolves once done, whether or not it worked. */
  jumpBack(sessionId: string): Promise<void>;
  /**
   * Lets the overlay take keyboard focus (true) or gives it up (false). Resolves once done, with
   * whether the overlay may now have focus: false if asked for it while hidden.
   */
  setKeyboardFocus(wanted: boolean): Promise<boolean>;
  /** Whether clicks where the pointer is should reach the overlay (true) or the window underneath (false). */
  setPointerOverContent(over: boolean): void;
  /** Calls the listener whenever the user shows the overlay again. Returns an unsubscribe function. */
  onShown(listener: () => void): () => void;
  /** Where the pointer is, relative to the page's top-left corner, or null if it isn't over the shown overlay. */
  getPointerPosition(): Promise<{ x: number; y: number } | null>;
  setContentHeight(height: number): void;
}
