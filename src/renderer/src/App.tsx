import { Component, Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  AllowIcon,
  CheckMark,
  ChevronIcon,
  ClockIcon,
  DenyIcon,
  DismissIcon,
  FailedMark,
  FolderIcon,
  JumpBackIcon,
  PlusIcon,
  RadioMark,
  StateIcon,
  SucceededMark,
  WarningIcon,
} from "./icons";
import {
  LEFT_OUT_MARK,
  type Hold,
  type SessionCard,
  type SessionCardSnapshot,
  type PermissionAnswer,
  type PermissionHold,
  type QuestionAnswer,
  type QuestionHold,
  type SessionState,
  type Step,
  type StepDetails,
  type Subagent,
} from "../../shared/session-card";

const STATE_TEXT: Record<SessionState, string> = {
  working: "Working",
  "needs-you": "Needs you",
  idle: "Idle",
  ended: "Ended",
};

function useSessionCards(): SessionCardSnapshot {
  const [cards, setCards] = useState<SessionCardSnapshot>([]);
  useEffect(() => {
    let received = false;
    let active = true;
    const unsubscribe = window.agentMonitor.onSessionCards((snapshot) => {
      received = true;
      setCards(snapshot);
    });
    // A pushed snapshot is newer than the one fetched here. And once this effect is cleaned
    // up (StrictMode runs it twice in development), its late reply must not overwrite anything.
    void window.agentMonitor.getSessionCards().then((snapshot) => {
      if (active && !received) setCards(snapshot);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return cards;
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

/**
 * Lets clicks on the overlay's transparent parts, such as the gaps between Session Cards or
 * beside the "No Sessions" pill, go to the window underneath. The window lets every click
 * through until this tells it the pointer is over a Session Card or the scrollbar.
 */
function usePassClicksThrough(cards: SessionCardSnapshot) {
  const over = useRef(false);
  /** Counts mouse moves and pointer requests, so an answer that comes back after a newer one is dropped. */
  const latest = useRef(0);
  const check = (target: Element | null, x: number) => {
    // The page's scrollbar is to the right of clientWidth, when the content is taller than the screen.
    const next = x >= document.documentElement.clientWidth || target?.closest(".session-card") != null;
    if (next === over.current) return;
    over.current = next;
    window.agentMonitor.setPointerOverContent(next);
  };
  /**
   * A Session Card can appear or go from under a pointer that isn't moving, sending no mouse
   * moves, so this asks where the pointer is. Outside the window, nothing here takes clicks.
   */
  const checkStillPointer = () => {
    const asked = ++latest.current;
    window.agentMonitor.getPointerPosition().then(
      (pointer) => {
        // The pointer has moved since (or been asked about again): that newer check stands.
        if (!pointer || asked !== latest.current) return;
        const inside = pointer.x >= 0 && pointer.y >= 0 && pointer.x < innerWidth && pointer.y < innerHeight;
        if (inside) check(document.elementFromPoint(pointer.x, pointer.y), pointer.x);
        else check(null, -1);
      },
      (error: unknown) => console.error("Agent Monitor: couldn't find the pointer", error),
    );
  };
  useEffect(() => {
    // A reloaded page starts here not over a Session Card; the main process may remember otherwise.
    window.agentMonitor.setPointerOverContent(false);
    const onMove = (event: MouseEvent) => {
      latest.current++;
      // With a button held (dragging the scrollbar, say), the drag carries on wherever it goes.
      if (event.buttons === 0) check(event.target as Element, event.clientX);
    };
    document.addEventListener("mousemove", onMove);
    // The window grows and shrinks with its content after the Session Cards change.
    window.addEventListener("resize", checkStillPointer);
    // Scrolling moves Session Cards and gaps under a pointer that isn't moving.
    window.addEventListener("scroll", checkStillPointer);
    // A hidden overlay gets no mouse moves, so the pointer may be somewhere else by the time it's shown.
    const unsubscribeShown = window.agentMonitor.onShown(checkStillPointer);
    return () => {
      document.removeEventListener("mousemove", onMove);
      window.removeEventListener("resize", checkStillPointer);
      window.removeEventListener("scroll", checkStillPointer);
      unsubscribeShown();
    };
  }, []);
  useEffect(checkStillPointer, [cards]);
}

/** A value from a Step's details, as text: strings as they are, anything else as indented JSON. */
function asText(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
}

/**
 * A note the core put in place of what it left out, between two LEFT_OUT_MARKs, which only the
 * core's own notes carry. The words are kept; the line breaks the core put around them are dropped,
 * written `\n` where the text is inside a value shown as JSON, as the note is shown as a block.
 * Nothing outside the marks is dropped, so the text shown is the text sent, notes aside.
 */
const LEFT_OUT_NOTE = new RegExp(
  `${LEFT_OUT_MARK}(?:\\n|\\\\n)?([^${LEFT_OUT_MARK}]*?)(?:\\n|\\\\n)?${LEFT_OUT_MARK}`,
);

/** Text from a Step's details or a prompt's input, with the core's notes of what it left out set apart. */
function DetailText({ text }: { text: string }) {
  // Splitting on a pattern with one group leaves the notes at the odd indexes.
  const parts = text.split(LEFT_OUT_NOTE);
  return (
    <pre className="detail-text">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <span key={i} className="detail-text__left-out">
            {part}
          </span>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </pre>
  );
}

/** One of a Step's details. An object is shown field by field, so multi-line output such as stdout reads naturally. */
function DetailValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <p className="detail-none">None</p>;
  if (typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return <p className="detail-none">None</p>;
    return (
      <dl className="detail-fields">
        {entries.map(([key, field]) => (
          <div key={key} className="detail-field">
            <dt>{key}</dt>
            <dd>
              <DetailText text={asText(field)} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return <DetailText text={asText(value)} />;
}

const DETAILS_FAILED = <p className="step-details step-details--none">Couldn't show these details.</p>;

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
  if (details === null) return <p className="step-details step-details--none">No longer available.</p>;
  const failed = step.outcome === "failed";
  const resultHeading = step.kind === "subagent-stop" ? "Last message" : failed ? "Error" : "Result";
  return (
    <div className="step-details">
      {step.subagent && (
        <section>
          <h3>Subagent</h3>
          {/* In full, with its id, which a Subagent's name alone may not give. As sent: it isn't kept text, so it has no notes. */}
          <pre className="detail-text">
            {step.subagent.type ? `${step.subagent.type} (${step.subagent.id})` : step.subagent.id}
          </pre>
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
          <h3 className={failed ? "step-details__error" : undefined}>{resultHeading}</h3>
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

/** A Subagent as the overlay names it: by its type, or by its id if Claude Code didn't give one. */
const subagentName = (subagent: Subagent) => subagent.type || subagent.id;

/** Who asked for a prompt or question: Claude, or one of its Subagents. */
const askerName = (hold: Hold) => (hold.subagent ? `Subagent ${subagentName(hold.subagent)}` : "Claude");

/** A Step taken by a Subagent, as opposed to the Session itself. */
type SubagentStep = Step & { subagent: Subagent };

/**
 * A Subagent's own tool calls. Its start and finish are things the parent Session did, so they
 * aren't: they stand at the parent's level, around the Subagent's Steps.
 */
const isBySubagent = (step: Step): step is SubagentStep => step.kind === "tool" && step.subagent !== null;

/**
 * The Session's Steps in order, each unbroken run of one Subagent's tool calls gathered together.
 * A run right below its own Subagent's start Step is plainly that Subagent's.
 */
type StepRun =
  | { subagentId: null; steps: [Step] }
  | { subagentId: string; steps: SubagentStep[]; belowItsStart: boolean };

function stepRuns(steps: readonly Step[]): StepRun[] {
  const runs: StepRun[] = [];
  for (const step of steps) {
    const last = runs.at(-1);
    if (!isBySubagent(step)) runs.push({ subagentId: null, steps: [step] });
    else if (last?.subagentId === step.subagent.id) last.steps.push(step);
    else {
      const above = last?.steps.at(-1);
      const belowItsStart = above?.kind === "subagent-start" && above.subagent?.id === step.subagent.id;
      runs.push({ subagentId: step.subagent.id, steps: [step], belowItsStart });
    }
  }
  return runs;
}

/**
 * The name to mark a Subagent's Steps with, by its id, when Steps of more than one Subagent are
 * listed: Subagents running side by side take turns, so a run away from its Subagent's start Step
 * could be taken for another's. Null when there's only one. Its name, with the start of its id
 * when another Subagent has the same type.
 */
function subagentTags(steps: readonly Step[]): Map<string, string> | null {
  const subagents = new Map<string, Subagent>();
  for (const step of steps) if (isBySubagent(step)) subagents.set(step.subagent.id, step.subagent);
  if (subagents.size < 2) return null;
  const typeCount = new Map<string, number>();
  for (const { type } of subagents.values()) typeCount.set(type, (typeCount.get(type) ?? 0) + 1);
  return new Map(
    [...subagents.values()].map((subagent) => [
      subagent.id,
      subagent.type && typeCount.get(subagent.type)! > 1
        ? `${subagent.type} ${subagent.id.slice(0, 6)}`
        : subagentName(subagent),
    ]),
  );
}

function StepRow({
  sessionId,
  step,
  subagentTag,
  open,
  onToggle,
  onDetailsShown,
}: {
  sessionId: string;
  step: Step;
  /** Set when Steps of several Subagents are listed and this one of theirs isn't right below its Subagent's start. */
  subagentTag: string | undefined;
  open: boolean;
  onToggle: (line: HTMLElement) => void;
  onDetailsShown: () => void;
}) {
  const failed = step.outcome === "failed";
  // A Subagent's finish leaves its last message out of the line: it's in the details.
  const summary = step.kind === "subagent-stop" ? "" : step.summary;
  return (
    <li className={`step${failed ? " step--failed" : ""}`} data-step-id={step.id}>
      <button
        type="button"
        className="step__line"
        aria-expanded={open}
        onClick={(e) => onToggle(e.currentTarget)}
        title={isBySubagent(step) ? `By Subagent ${subagentName(step.subagent)}` : undefined}
      >
        <span className="step__mark" role="img" aria-label={failed ? "Failed" : "Succeeded"}>
          {failed ? <FailedMark /> : <SucceededMark />}
        </span>
        <span className="step__name">{stepTitle(step)}</span>
        {summary && <span className="step__summary">{summary}</span>}
        {subagentTag && <span className="step__subagent">{subagentTag}</span>}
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
 * The Session Card's Steps, oldest first, with at most one expanded. The list starts at the newest Step
 * and follows new ones while it's scrolled to the bottom and no Step is expanded, so a new Step
 * never moves a Step being read.
 */
function StepList({ card }: { card: SessionCard }) {
  const ref = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const [openId, setOpenId] = useState<number | null>(null);
  const anyOpen = openId !== null && card.steps.some((step) => step.id === openId);
  const newestId = card.steps.at(-1)?.id;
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

  const tags = subagentTags(card.steps);
  const row = (step: Step, tagged = false) => (
    <StepRow
      key={step.id}
      sessionId={card.sessionId}
      step={step}
      subagentTag={tagged && isBySubagent(step) ? tags?.get(step.subagent.id) : undefined}
      open={step.id === openId}
      onToggle={(line) => toggle(step.id, line)}
      onDetailsShown={detailsShown}
    />
  );
  return (
    <section className="steps" aria-label={`Steps of ${card.label.folder || "this Session"}`}>
      <p className="steps__title">Steps</p>
      {card.steps.length === 0 ? (
        <p className="steps__empty">No Steps yet.</p>
      ) : (
        <ol
          className="steps__list"
          ref={ref}
          onScroll={(e) => (atBottom.current = isScrolledToBottom(e.currentTarget))}
          // Scrolling by hand while new details load cancels keeping the clicked line in place, so the
          // list doesn't undo it. The window has keyboard focus only while "Other" is typed into, so the wheel and scrollbar are the
          // only ways to scroll. Clicking a Step also lands here, before its click sets a new anchor.
          onWheel={() => (anchor.current = null)}
          onPointerDown={() => (anchor.current = null)}
        >
          {stepRuns(card.steps).map((run) =>
            run.subagentId === null ? (
              row(run.steps[0])
            ) : (
              // A Subagent's run of Steps, indented under a line of its own.
              <li key={`run-${run.steps[0]!.id}`} className="step-run">
                <ol>{run.steps.map((step) => row(step, !run.belowItsStart))}</ol>
              </li>
            ),
          )}
        </ol>
      )}
    </section>
  );
}

/** The current time, updated a few times a second while the component is shown. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** How long a held prompt or question has left before it Falls through to VS Code. */
function HoldCountdown({ hold }: { hold: Hold }) {
  const now = useNow();
  const length = hold.heldUntil - hold.heldSince;
  // The bar runs down by itself, as a CSS animation started partway through. Its delay is worked
  // out once: changing it later would move the bar.
  const [elapsed] = useState(() => Math.min(length, Math.max(0, Date.now() - hold.heldSince)));
  const secondsLeft = Math.max(0, Math.ceil((hold.heldUntil - now) / 1000));
  return (
    <div className="countdown">
      <div className="countdown__track">
        <div
          className="countdown__bar"
          style={{ animationDuration: `${length}ms`, animationDelay: `-${elapsed}ms` }}
        />
      </div>
      <span className="countdown__text">{secondsLeft} s left</span>
    </div>
  );
}

/**
 * A permission prompt on its Session Card. While it's held, the user can answer it here. Once it has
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
  const asker = askerName(hold);
  const tool = hold.toolName || "a tool";
  const held = hold.status === "held";

  return (
    <section className={`hold hold--${hold.status}`} aria-label={`Permission for ${tool}`}>
      <p className="hold__ask">
        {asker} wants to use <strong>{tool}</strong>
      </p>
      {hold.summary && (
        <p className="hold__summary" title={hold.summary}>
          {hold.summary}
        </p>
      )}
      {hold.cwd && (
        <p className="hold__cwd" title={hold.cwd}>
          <FolderIcon />
          <span>in {hold.cwd}</span>
        </p>
      )}
      <details className="hold__input">
        <summary>
          Full input
          <ChevronIcon />
        </summary>
        <StepDetailsBoundary>
          <div className="hold__input-body">
            <DetailValue value={hold.input} />
          </div>
        </StepDetailsBoundary>
      </details>
      {hold.inputShortened && (
        // Before every button that approves the call, Always allow included.
        <HoldNotice icon={<WarningIcon />}>
          Part of the input isn't shown here. Allowing approves all of it: check it in VS Code.
        </HoldNotice>
      )}
      {held && hold.alwaysAllow.length > 0 && (
        // A suggested rule can be wider than this one call, so say what Always allow agrees to.
        <div className="hold__always-allow">
          <p className="hold__always-allow-title">Always allow would add</p>
          <ul>
            {hold.alwaysAllow.map((change, i) => (
              <li key={i}>
                <PlusIcon />
                <span>{change}</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="hold__always-allow-button"
            disabled={sending}
            onClick={() => answer("always-allow")}
          >
            Always allow
          </button>
        </div>
      )}
      {held ? (
        <>
          <HoldCountdown hold={hold} />
          <div className="hold__answers">
            <button type="button" className="hold__answer hold__answer--deny" disabled={sending} onClick={() => answer("deny")}>
              <DenyIcon />
              Deny
            </button>
            <button
              type="button"
              className="hold__answer hold__answer--allow"
              disabled={sending}
              onClick={() => answer("allow")}
            >
              <AllowIcon />
              Allow
            </button>
          </div>
        </>
      ) : (
        <AnswerInVsCode />
      )}
    </section>
  );
}

/** A line on a prompt or question that the user must not miss. */
function HoldNotice({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="hold__notice">
      <span className="hold__notice-icon">{icon}</span>
      <span>{children}</span>
    </p>
  );
}

/** Shown once a prompt or question has fallen through, in place of its buttons. */
const AnswerInVsCode = () => <HoldNotice icon={<ClockIcon />}>Answer in VS Code</HoldNotice>;

/**
 * The text field the overlay last took keyboard focus for, or null. Moving from one "Other" field
 * to another blurs the first only after the second has taken focus, so the first mustn't give it up.
 */
let focusOwner: object | null = null;

/**
 * Lets the overlay take keyboard focus for a text field, only once the user clicks into it, and
 * gives it up when they leave the field. The overlay never takes focus any other way.
 */
function useKeyboardWhileTyping() {
  const ref = useRef<HTMLInputElement>(null);
  const focusTaken = useRef(false);
  const release = () => {
    if (!focusTaken.current) return;
    focusTaken.current = false;
    if (focusOwner !== ref) return;
    focusOwner = null;
    void window.agentMonitor.setKeyboardFocus(false);
  };
  // The field goes away when its question is answered or falls through, which fires no blur.
  useEffect(() => release, []);
  return {
    ref,
    onMouseDown: (e: React.MouseEvent<HTMLInputElement>) => {
      if (focusTaken.current) return;
      // The window can't take focus yet, so focusing the field now would do nothing. It's
      // focused once the window can.
      e.preventDefault();
      focusTaken.current = true;
      focusOwner = ref;
      void window.agentMonitor.setKeyboardFocus(true).then((taken) => {
        if (taken) {
          ref.current?.focus();
        } else {
          // Hidden meanwhile: the next click into the field asks again.
          focusTaken.current = false;
          if (focusOwner === ref) focusOwner = null;
        }
      });
    },
    onBlur: release,
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Escape") e.currentTarget.blur();
    },
  };
}

const NO_ANSWER: QuestionAnswer = { options: [], other: "" };

/** Whether an answer chooses something: an option, or text typed into Other. */
const hasChoice = (answer: QuestionAnswer) => answer.options.length > 0 || answer.other.trim() !== "";

/**
 * A question on its Session Card. While it's held, the user can answer it here: choices for every
 * question, then Submit. Once it has fallen through, only VS Code can answer it, and it stays until
 * the Session moves on.
 */
function QuestionPrompt({ hold }: { hold: QuestionHold }) {
  const [answers, setAnswers] = useState<readonly QuestionAnswer[]>(() => hold.questions.map(() => NO_ANSWER));
  const [sending, setSending] = useState(false);
  const complete = answers.every(hasChoice);
  const asker = askerName(hold);
  const held = hold.status === "held";

  const send = (final: readonly QuestionAnswer[]) => {
    setSending(true);
    // If the Hold ended meanwhile, the next snapshot replaces or removes this question.
    window.agentMonitor.answerQuestion(hold.id, final).then(
      () => setSending(false),
      (error: unknown) => {
        console.error("Agent Monitor: couldn't send a question's answers", error);
        setSending(false);
      },
    );
  };
  const update = (index: number, change: (answer: QuestionAnswer) => QuestionAnswer) =>
    setAnswers((current) => current.map((answer, i) => (i === index ? change(answer) : answer)));
  const choose = (index: number, label: string) => {
    const question = hold.questions[index]!;
    update(index, (answer) =>
      question.multiSelect
        ? {
            ...answer,
            options: answer.options.includes(label)
              ? answer.options.filter((o) => o !== label)
              : [...answer.options, label],
          }
        : // A single-select question takes one option or the Other text, not both.
          { options: [label], other: "" },
    );
  };
  const typeOther = (index: number, text: string) =>
    update(index, (answer) => (hold.questions[index]!.multiSelect ? { ...answer, other: text } : { options: [], other: text }));

  return (
    <form
      className={`hold hold--${hold.status} question`}
      aria-label="Question"
      onSubmit={(e) => {
        e.preventDefault();
        if (held && complete && !sending) send(answers);
      }}
    >
      <p className="hold__ask">{asker} asks</p>
      {hold.questions.map((question, index) => (
        <Fragment key={index}>
          {/* Not the fieldset's own border: its legend would hide it. */}
          {index > 0 && <hr className="question__divider" />}
          <QuestionField
            question={question}
            answer={answers[index] ?? NO_ANSWER}
            held={held}
            disabled={sending}
            onChoose={(label) => choose(index, label)}
            onTypeOther={(text) => typeOther(index, text)}
          />
        </Fragment>
      ))}
      {held ? (
        <>
          <HoldCountdown hold={hold} />
          <button type="submit" className="hold__submit" disabled={sending || !complete}>
            Submit
          </button>
        </>
      ) : (
        <AnswerInVsCode />
      )}
    </form>
  );
}

function QuestionField({
  question,
  answer,
  held,
  disabled,
  onChoose,
  onTypeOther,
}: {
  question: QuestionHold["questions"][number];
  answer: QuestionAnswer;
  /** False once the question has fallen through: it's shown, but only VS Code can answer it. */
  held: boolean;
  disabled: boolean;
  onChoose: (label: string) => void;
  onTypeOther: (text: string) => void;
}) {
  // The tag and the hint sit on their own line, above the question.
  const tagLine = (question.header || question.multiSelect) && (
    <span className="question__tags">
      {question.header && <span className="question__header">{question.header}</span>}
      {question.multiSelect && <span className="question__hint">Choose any</span>}
    </span>
  );
  const legend = (
    <legend className="question__text">
      {tagLine}
      <span className="question__question">{question.question}</span>
    </legend>
  );
  if (!held) {
    // Plain text, not buttons, and with no earlier choice marked: nothing was sent from here.
    return (
      <fieldset className="question__field">
        {legend}
        <ul className="question__listed">
          {question.options.map((option) => (
            <li key={option.label}>
              <span className="question__label">{option.label}</span>
              {option.description && <span className="question__description">{option.description}</span>}
            </li>
          ))}
        </ul>
      </fieldset>
    );
  }
  // Multi-select options with nothing to say beyond their label fit side by side, as chips.
  const chips = question.multiSelect && question.options.every((option) => !option.description);
  return (
    // The fieldset is named by its legend. A single-select question's is the radio group, so the
    // question isn't read out a second time for a group of its own.
    <fieldset className="question__field" disabled={disabled} role={question.multiSelect ? undefined : "radiogroup"}>
      {legend}
      <div className={`question__options${chips ? " question__options--chips" : ""}`}>
        {question.options.map((option) => {
          const chosen = answer.options.includes(option.label);
          return (
            <button
              key={option.label}
              type="button"
              className={`question__option${chosen ? " question__option--chosen" : ""}`}
              role={question.multiSelect ? "checkbox" : "radio"}
              aria-checked={chosen}
              onClick={() => onChoose(option.label)}
            >
              <span className="question__mark">
                {question.multiSelect ? <CheckMark chosen={chosen} /> : <RadioMark chosen={chosen} />}
              </span>
              <span className="question__option-text">
                <span className="question__label">{option.label}</span>
                {option.description && <span className="question__description">{option.description}</span>}
              </span>
            </button>
          );
        })}
      </div>
      <OtherField question={question.question} text={answer.other} onType={onTypeOther} />
    </fieldset>
  );
}

/** The free-text "Other" answer: the only place the overlay takes keyboard focus. */
function OtherField({ question, text, onType }: { question: string; text: string; onType: (text: string) => void }) {
  // Its own component, so the overlay gives focus back whenever the field goes away.
  const typing = useKeyboardWhileTyping();
  return (
    <input
      {...typing}
      className="question__other"
      type="text"
      placeholder="Other…"
      aria-label={`Other answer to: ${question}`}
      value={text}
      onChange={(e) => onType(e.target.value)}
    />
  );
}

/** The @keyframes in styles.css that glows a Session Card as it turns Idle. */
const IDLE_GLOW_ANIMATION = "idle-glow";

/**
 * Whether the Session Card has just turned Idle, for its glow. Only a change seen while the
 * overlay is open counts: a Session Card that is Idle when it first appears doesn't glow. It stops
 * once the glow has run. With Windows' animation effects off, the glow never runs, so it stays
 * until the state changes again, with nothing to show.
 */
function useJustBecameIdle(state: SessionState) {
  const previous = useRef(state);
  const [active, setActive] = useState(false);
  useLayoutEffect(() => {
    if (state !== previous.current) setActive(state === "idle");
    previous.current = state;
  }, [state]);
  return {
    active,
    onAnimationEnd: (e: React.AnimationEvent) => {
      // The glow is on the Session Card's ::after layer, whose animations fire on the card itself.
      if (e.target === e.currentTarget && e.animationName === IDLE_GLOW_ANIMATION) setActive(false);
    },
  };
}

function SessionCardView({
  card,
  open,
  onToggle,
  onDismiss,
}: {
  card: SessionCard;
  open: boolean;
  onToggle: () => void;
  onDismiss: () => void;
}) {
  const { label, colour, state, holds } = card;
  // Nothing to show if it fails: the core logs why, and VS Code is where the user is headed anyway.
  const jumpBack = () =>
    window.agentMonitor.jumpBack(card.sessionId).catch((error: unknown) => {
      console.error("Agent Monitor: couldn't jump back to a Session", error);
    });
  const sessionName = label.folder || "this Session";
  // Glows while the overlay can still answer one of its prompts, and goes steady once all have fallen through.
  const holding = holds.some((hold) => hold.status === "held");
  const justIdle = useJustBecameIdle(state);
  const classes = [
    "session-card",
    `session-card--${state}`,
    holding && "session-card--holding",
    justIdle.active && "session-card--just-idle",
  ].filter(Boolean);
  return (
    <li
      className={classes.join(" ")}
      style={{ "--session-card-colour": colour } as React.CSSProperties}
      onAnimationEnd={justIdle.onAnimationEnd}
    >
      <div className="session-card__top">
        <button type="button" className="session-card__header" aria-expanded={open} onClick={onToggle}>
          <span className="session-card__initial" aria-hidden="true">
            {label.folder.slice(0, 1).toUpperCase() || "?"}
          </span>
          <span className="session-card__folder" title={label.folder}>
            {label.folder || "Unknown folder"}
          </span>
          <span className="session-card__state">
            <StateIcon state={state} />
            {STATE_TEXT[state]}
          </span>
          {label.prompt && (
            <span className="session-card__prompt" title={label.prompt}>
              {label.prompt}
            </span>
          )}
        </button>
        <div className="session-card__actions">
          <button
            type="button"
            className="session-card__action"
            aria-label={`Jump back to ${sessionName} in VS Code`}
            title="Jump back to this Session in VS Code"
            onClick={jumpBack}
          >
            <JumpBackIcon />
          </button>
          {/* Offered in every state: a Session whose VS Code was killed never ends, and stays Working or Needs you. */}
          <button
            type="button"
            className="session-card__action"
            aria-label={`Dismiss ${sessionName}`}
            title={
              state === "ended"
                ? "Dismiss. The Session has ended, so its Steps are forgotten."
                : "Dismiss. It comes back if the Session does anything new."
            }
            onClick={onDismiss}
          >
            <DismissIcon />
          </button>
        </div>
      </div>
      {holds.map((hold) =>
        hold.kind === "question" ? (
          <QuestionPrompt key={hold.id} hold={hold} />
        ) : (
          <PermissionPrompt key={hold.id} hold={hold} />
        ),
      )}
      {open && <StepList card={card} />}
    </li>
  );
}

export function App() {
  const cards = useSessionCards();
  const ref = useReportContentHeight();
  usePassClicksThrough(cards);
  const [openSessions, setOpenSessions] = useState<ReadonlySet<string>>(new Set());
  const toggle = (sessionId: string) =>
    setOpenSessions((open) => {
      const next = new Set(open);
      if (!next.delete(sessionId)) next.add(sessionId);
      return next;
    });
  const dismiss = (sessionId: string) => {
    // A Session Card that comes back starts with its Steps hidden.
    setOpenSessions((open) => {
      const next = new Set(open);
      next.delete(sessionId);
      return next;
    });
    window.agentMonitor.dismiss(sessionId).catch((error: unknown) => {
      console.error("Agent Monitor: couldn't Dismiss a Session Card", error);
    });
  };

  return (
    <div className="overlay" ref={ref}>
      {cards.length === 0 ? (
        <div className="no-sessions-pill" role="status">
          <span className="no-sessions-pill__dot" aria-hidden="true" />
          No Sessions
        </div>
      ) : (
        <ul className="session-cards" aria-label="Claude Code Sessions">
          {cards.map((card) => (
            <SessionCardView
              key={card.sessionId}
              card={card}
              open={openSessions.has(card.sessionId)}
              onToggle={() => toggle(card.sessionId)}
              onDismiss={() => dismiss(card.sessionId)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
