import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Buddy, BuddySnapshot, SessionState } from "../../shared/buddy";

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
    const unsubscribe = window.agentMonitor.onBuddies((snapshot) => {
      received = true;
      setBuddies(snapshot);
    });
    // A snapshot pushed before this subscribed is newer than the one fetched here.
    void window.agentMonitor.getBuddies().then((snapshot) => {
      if (!received) setBuddies(snapshot);
    });
    return unsubscribe;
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

function BuddyCard({ buddy }: { buddy: Buddy }) {
  const { label, colour, state } = buddy;
  return (
    <li className={`buddy buddy--${state}`} style={{ "--buddy-colour": colour } as React.CSSProperties}>
      <span className="buddy__initial" aria-hidden="true">
        {label.folder.slice(0, 1).toUpperCase() || "?"}
      </span>
      <span className="buddy__label">
        <span className="buddy__folder">{label.folder || "Unknown folder"}</span>
        {label.prompt && <span className="buddy__prompt">{label.prompt}</span>}
      </span>
      <span className="buddy__state">{STATE_TEXT[state]}</span>
    </li>
  );
}

export function App() {
  const buddies = useBuddies();
  const ref = useReportContentHeight();
  return (
    <div className="overlay" ref={ref}>
      {buddies.length > 0 && (
        <ul className="buddies" aria-label="Claude Code Sessions">
          {buddies.map((buddy) => (
            <BuddyCard key={buddy.sessionId} buddy={buddy} />
          ))}
        </ul>
      )}
    </div>
  );
}
