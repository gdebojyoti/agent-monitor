import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  PERMISSION_ANSWERS,
  type Buddy,
  type BuddySnapshot,
  type PermissionAnswer,
  type PermissionHold,
  type SessionState,
  type Step,
  type StepDetails,
} from "../../shared/buddy";

const STATE_TEXT: Record<SessionState, string> = {
  working: "Working",
  "needs-you": "Needs you",
  idle: "Idle",
  ended: "Ended",
};

function useBuddies(): BuddySnapshot {
  const [buddies, setBuddies] = useState<BuddySnapshot>([]);
  useEffect(() => {
    let received = false;
    let active = true;
    const unsubscribe = window.agentMonitor.onBuddies((snapshot) => {
      received = true;
      setBuddies(snapshot);
    });
    // A pushed snapshot is newer than the one fetched here. And once this effect is cleaned
    // up (StrictMode runs it twice in development), its late reply must not overwrite anything.
    void window.agentMonitor.getBuddies().then((snapshot) => {
      if (active && !received) setBuddies(snapshot);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return buddies;
}

/** Keeps the window as tall as the overlay's content, so it covers as little of the screen as possible. */
function useReportContentHeight() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const report = () => window.agentMonitor.setContentHeight(element.getBoundingClientRect().height);
    const observer = new ResizeObserver(report);
    observer.observe(element);
    report();
    return () => observer.disconnect();
  }, []);
  return ref;
}

/** A value from a Step's details, as text: strings as they are, anything else as indented JSON. */
function asText(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
}

/** One of a Step's details. An object is shown field by field, so multi-line output such as stdout reads naturally. */
function DetailValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <p className="step-details__none">None</p>;
  if (typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return <p className="step-details__none">None</p>;
    return (
      <dl className="step-details__fields">
        {entries.map(([key, field]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              <pre>{asText(field)}</pre>
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return <pre>{asText(value)}</pre>;
}

const DETAILS_FAILED = <p className="step-details step-details__none">Couldn't show these details.</p>;

/**
 * Keeps a Step whose details can't be drawn (for example, too deeply nested to format) from
 * taking the whole overlay down with it: React removes everything above an uncaught render error.
 */
class StepDetailsBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("Agent Monitor: couldn't show a Step's details", error);
  }
  render() {
    return this.state.failed ? DETAILS_FAILED : this.props.children;
  }
}

function StepDetailsView({ sessionId, step, onShown }: { sessionId: string; step: Step; onShown: () => void }) {
  const [details, setDetails] = useState<StepDetails | null | "loading" | "failed">("loading");
  // Fetched again only when the Step's details change, as a Subagent's start Step's do when the
  // Agent call that launched it finishes. Not on every snapshot: each one brings a new copy of
  // every Step, and an expanded Step's details can be large.
  useEffect(() => {
    let active = true;
    window.agentMonitor.getStepDetails(sessionId, step.id).then(
      (fetched) => {
        if (active) setDetails(fetched);
      },
      // Fetching fails if the main process can't send the details.
      (error: unknown) => {
        console.error("Agent Monitor: couldn't fetch a Step's details", error);
        if (active) setDetails("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId, step.id, step.revision]);
  useLayoutEffect(() => {
    if (details !== "loading") onShown();
    // Only once the details have arrived and taken their space.
  }, [details]);

  if (details === "loading") return null;
  if (details === "failed") return DETAILS_FAILED;
  if (details === null) return <p className="step-details step-details__none">No longer available.</p>;
  const resultHeading = step.kind === "subagent-stop" ? "Last message" : step.outcome === "failed" ? "Error" : "Result";
  return (
    <div className="step-details">
      {step.subagent && (
        <section>
          <h3>Subagent</h3>
          <pre>{`${step.subagent.type || "unknown type"} (${step.subagent.id})`}</pre>
        </section>
      )}
      {(step.kind === "tool" || details.input !== null) && (
        <section>
          <h3>Input</h3>
          <DetailValue value={details.input} />
        </section>
      )}
      {(step.kind === "tool" || details.result !== null) && (
        <section>
          <h3>{resultHeading}</h3>
          <DetailValue value={details.result} />
        </section>
      )}
    </div>
  );
}

function stepTitle(step: Step): string {
  switch (step.kind) {
    case "tool":
      return step.name || "Unknown tool";
    case "subagent-start":
      return `Subagent: ${step.name || "unknown type"}`;
    case "subagent-stop":
      return `Subagent finished: ${step.name || "unknown type"}`;
  }
}

function StepRow({
  sessionId,
  step,
  open,
  onToggle,
  onDetailsShown,
}: {
  sessionId: string;
  step: Step;
  open: boolean;
  onToggle: (line: HTMLElement) => void;
  onDetailsShown: () => void;
}) {
  const failed = step.outcome === "failed";
  // A Subagent's own tool calls are indented under its start Step. Its start and finish
  // are things the parent Session did, so they aren't.
  const bySubagent = step.kind === "tool" && step.subagent !== null;
  return (
    <li className={`step${failed ? " step--failed" : ""}${bySubagent ? " step--by-subagent" : ""}`} data-step-id={step.id}>
      <button
        type="button"
        className="step__line"
        aria-expanded={open}
        onClick={(e) => onToggle(e.currentTarget)}
        title={bySubagent ? `By Subagent ${step.subagent!.type || step.subagent!.id}` : undefined}
      >
        <span className="step__mark" aria-label={failed ? "Failed" : "Succeeded"}>
          {failed ? "✕" : "✓"}
        </span>
        <span className="step__name">{stepTitle(step)}</span>
        {step.summary && <span className="step__summary">{step.summary}</span>}
      </button>
      {open && (
        <StepDetailsBoundary>
          <StepDetailsView sessionId={sessionId} step={step} onShown={onDetailsShown} />
        </StepDetailsBoundary>
      )}
    </li>
  );
}

function isScrolledToBottom(list: HTMLElement): boolean {
  return list.scrollHeight - list.scrollTop - list.clientHeight < 4;
}

/**
 * The Buddy's Steps, oldest first, with at most one expanded. The list starts at the newest Step
 * and follows new ones while it's scrolled to the bottom and no Step is expanded, so a new Step
 * never moves a Step being read.
 */
function StepList({ buddy }: { buddy: Buddy }) {
  const ref = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const [openId, setOpenId] = useState<number | null>(null);
  const anyOpen = openId !== null && buddy.steps.some((step) => step.id === openId);
  const newestId = buddy.steps.at(-1)?.id;
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    if (atBottom.current && !anyOpen) list.scrollTop = list.scrollHeight;
    // A Step that arrives while the list isn't following can leave it short of the bottom.
    else atBottom.current = isScrolledToBottom(list);
    // Only a new Step should scroll the list, not closing an expanded one.
  }, [newestId]);

  // Opening a Step closes the one already open. If that one is above, closing it would pull the
  // clicked line up from under the pointer, so the list scrolls to keep the line where it was.
  // It does so again once the new details arrive: until then the list may be too short to scroll
  // that far. In a list short enough to fit, the line still moves, but nothing is hidden.
  const anchor = useRef<{ stepId: number; offset: number } | null>(null);
  const toggle = (stepId: number, line: HTMLElement) => {
    const list = ref.current;
    if (list) anchor.current = { stepId, offset: line.getBoundingClientRect().top - list.getBoundingClientRect().top };
    setOpenId((open) => (open === stepId ? null : stepId));
  };
  const keepClickedLineInPlace = () => {
    const list = ref.current;
    const kept = anchor.current;
    const row = kept && list?.querySelector<HTMLElement>(`[data-step-id="${kept.stepId}"]`);
    if (!list || !kept || !row) return;
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - kept.offset;
  };
  useLayoutEffect(() => {
    keepClickedLineInPlace();
    // Closing a Step loads no details, so there's nothing more to wait for.
    if (openId === null) anchor.current = null;
  }, [openId]);
  const detailsShown = () => {
    keepClickedLineInPlace();
    anchor.current = null;
  };

  if (buddy.steps.length === 0) return <p className="steps steps--empty">No Steps yet.</p>;
  return (
    <ol
      className="steps"
      ref={ref}
      aria-label={`Steps of ${buddy.label.folder || "this Session"}`}
      onScroll={(e) => (atBottom.current = isScrolledToBottom(e.currentTarget))}
      // Scrolling by hand while new details load cancels keeping the clicked line in place, so the
      // list doesn't undo it. The window never has keyboard focus, so the wheel and scrollbar are the
      // only ways to scroll. Clicking a Step also lands here, before its click sets a new anchor.
      onWheel={() => (anchor.current = null)}
      onPointerDown={() => (anchor.current = null)}
    >
      {buddy.steps.map((step) => (
        <StepRow
          key={step.id}
          sessionId={buddy.sessionId}
          step={step}
          open={step.id === openId}
          onToggle={(line) => toggle(step.id, line)}
          onDetailsShown={detailsShown}
        />
      ))}
    </ol>
  );
}

const ANSWER_TEXT: Record<PermissionAnswer, string> = {
  allow: "Allow",
  "always-allow": "Always allow",
  deny: "Deny",
};

/**
 * A permission prompt on its Buddy. While it's held, the user can answer it here. Once it has
 * fallen through, only VS Code can, and it stays until the Session moves on.
 */
function PermissionPrompt({ hold }: { hold: PermissionHold }) {
  const [sending, setSending] = useState(false);
  const answer = (choice: PermissionAnswer) => {
    setSending(true);
    // If the Hold ended meanwhile, the next snapshot replaces or removes this prompt.
    window.agentMonitor.answerPermission(hold.id, choice).then(
      () => setSending(false),
      (error: unknown) => {
        console.error("Agent Monitor: couldn't send a permission answer", error);
        setSending(false);
      },
    );
  };
  const answers = PERMISSION_ANSWERS.filter((choice) => choice !== "always-allow" || hold.alwaysAllow.length > 0);
  const asker = hold.subagent ? `Subagent ${hold.subagent.type || hold.subagent.id}` : "Claude";
  const tool = hold.toolName || "a tool";

  return (
    <section className={`hold hold--${hold.status}`} aria-label={`Permission for ${tool}`}>
      <p className="hold__ask">
        {asker} wants to use <strong>{tool}</strong>
      </p>
      {hold.summary && <p className="hold__summary">{hold.summary}</p>}
      {hold.cwd && (
        <p className="hold__cwd" title={hold.cwd}>
          in {hold.cwd}
        </p>
      )}
      <details className="hold__input">
        <summary>Input</summary>
        <StepDetailsBoundary>
          <div className="step-details">
            <DetailValue value={hold.input} />
          </div>
        </StepDetailsBoundary>
      </details>
      {hold.inputShortened && (
        <p className="hold__warning">Part of the input isn't shown here. Allow approves all of it: check it in VS Code.</p>
      )}
      {hold.status === "held" ? (
        <>
          <div className="hold__answers">
            {answers.map((choice) => (
              <button
                key={choice}
                type="button"
                className={`hold__answer hold__answer--${choice}`}
                disabled={sending}
                onClick={() => answer(choice)}
              >
                {ANSWER_TEXT[choice]}
              </button>
            ))}
          </div>
          {hold.alwaysAllow.length > 0 && (
            // A suggested rule can be wider than this one call, so say what Always allow agrees to.
            <div className="hold__always-allow">
              <p>Always allow also:</p>
              <ul>
                {hold.alwaysAllow.map((change, i) => (
                  <li key={i}>{change}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : (
        <p className="hold__fallen-through">Answer in VS Code</p>
      )}
    </section>
  );
}

function BuddyCard({ buddy, open, onToggle }: { buddy: Buddy; open: boolean; onToggle: () => void }) {
  const { label, colour, state, holds } = buddy;
  return (
    <li className={`buddy buddy--${state}`} style={{ "--buddy-colour": colour } as React.CSSProperties}>
      <button type="button" className="buddy__header" aria-expanded={open} onClick={onToggle}>
        <span className="buddy__initial" aria-hidden="true">
          {label.folder.slice(0, 1).toUpperCase() || "?"}
        </span>
        <span className="buddy__label">
          <span className="buddy__folder">{label.folder || "Unknown folder"}</span>
          {label.prompt && <span className="buddy__prompt">{label.prompt}</span>}
        </span>
        <span className="buddy__state">{STATE_TEXT[state]}</span>
      </button>
      {holds.map((hold) => (
        <PermissionPrompt key={hold.id} hold={hold} />
      ))}
      {open && <StepList buddy={buddy} />}
    </li>
  );
}

export function App() {
  const buddies = useBuddies();
  const ref = useReportContentHeight();
  const [openSessions, setOpenSessions] = useState<ReadonlySet<string>>(new Set());
  const toggle = (sessionId: string) =>
    setOpenSessions((open) => {
      const next = new Set(open);
      if (!next.delete(sessionId)) next.add(sessionId);
      return next;
    });

  return (
    <div className="overlay" ref={ref}>
      {buddies.length > 0 && (
        <ul className="buddies" aria-label="Claude Code Sessions">
          {buddies.map((buddy) => (
            <BuddyCard
              key={buddy.sessionId}
              buddy={buddy}
              open={openSessions.has(buddy.sessionId)}
              onToggle={() => toggle(buddy.sessionId)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
