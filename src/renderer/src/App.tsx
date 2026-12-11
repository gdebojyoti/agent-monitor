import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Buddy, BuddySnapshot, SessionState, Step, StepDetails } from "../../shared/buddy";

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

function StepDetailsView({ sessionId, step }: { sessionId: string; step: Step }) {
  const [details, setDetails] = useState<StepDetails | null | "loading">("loading");
  useEffect(() => {
    let active = true;
    void window.agentMonitor.getStepDetails(sessionId, step.id).then((d) => {
      if (active) setDetails(d);
    });
    return () => {
      active = false;
    };
  }, [sessionId, step.id]);

  if (details === "loading") return null;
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
      {step.kind === "tool" && (
        <section>
          <h3>Input</h3>
          <DetailValue value={details.input} />
        </section>
      )}
      {step.kind !== "subagent-start" && (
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
      return `Subagent started: ${step.name || "unknown type"}`;
    case "subagent-stop":
      return `Subagent finished: ${step.name || "unknown type"}`;
  }
}

function StepRow({ sessionId, step }: { sessionId: string; step: Step }) {
  const [open, setOpen] = useState(false);
  const failed = step.outcome === "failed";
  return (
    <li className={`step${failed ? " step--failed" : ""}${step.subagent ? " step--subagent" : ""}`}>
      <button
        type="button"
        className="step__line"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={step.subagent ? `By Subagent ${step.subagent.type || step.subagent.id}` : undefined}
      >
        <span className="step__mark" aria-label={failed ? "Failed" : "Succeeded"}>
          {failed ? "✕" : "✓"}
        </span>
        <span className="step__name">{stepTitle(step)}</span>
        {step.summary && <span className="step__summary">{step.summary}</span>}
      </button>
      {open && <StepDetailsView sessionId={sessionId} step={step} />}
    </li>
  );
}

/** The Buddy's Steps, oldest first, scrolled to the newest and following new ones unless the user scrolled up. */
function StepList({ buddy }: { buddy: Buddy }) {
  const ref = useRef<HTMLOListElement>(null);
  const followNewest = useRef(true);
  const newestId = buddy.steps.at(-1)?.id;
  useLayoutEffect(() => {
    const list = ref.current;
    if (list && followNewest.current) list.scrollTop = list.scrollHeight;
  }, [newestId]);

  if (buddy.steps.length === 0) return <p className="steps steps--empty">No Steps yet.</p>;
  return (
    <ol
      className="steps"
      ref={ref}
      aria-label={`Steps of ${buddy.label.folder || "this Session"}`}
      onScroll={(e) => {
        const list = e.currentTarget;
        followNewest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 4;
      }}
    >
      {buddy.steps.map((step) => (
        <StepRow key={step.id} sessionId={buddy.sessionId} step={step} />
      ))}
    </ol>
  );
}

function BuddyCard({ buddy, open, onToggle }: { buddy: Buddy; open: boolean; onToggle: () => void }) {
  const { label, colour, state } = buddy;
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
