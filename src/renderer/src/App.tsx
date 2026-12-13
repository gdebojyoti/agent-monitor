import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  PERMISSION_ANSWERS,
  type SessionCard,
  type SessionCardSnapshot,
  type PermissionAnswer,
  type PermissionHold,
  type QuestionAnswer,
  type QuestionHold,
  type SessionState,
  type Step,
  type StepDetails,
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

  if (card.steps.length === 0) return <p className="steps steps--empty">No Steps yet.</p>;
  return (
    <ol
      className="steps"
      ref={ref}
      aria-label={`Steps of ${card.label.folder || "this Session"}`}
      onScroll={(e) => (atBottom.current = isScrolledToBottom(e.currentTarget))}
      // Scrolling by hand while new details load cancels keeping the clicked line in place, so the
      // list doesn't undo it. The window has keyboard focus only while "Other" is typed into, so the wheel and scrollbar are the
      // only ways to scroll. Clicking a Step also lands here, before its click sets a new anchor.
      onWheel={() => (anchor.current = null)}
      onPointerDown={() => (anchor.current = null)}
    >
      {card.steps.map((step) => (
        <StepRow
          key={step.id}
          sessionId={card.sessionId}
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
      void window.agentMonitor.setKeyboardFocus(true).then(() => ref.current?.focus());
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
 * A question on its Session Card. While it's held, the user can answer it here: one click for a lone
 * single-select question, otherwise choices for every question and then Submit. Once it has fallen
 * through, only VS Code can answer it, and it stays until the Session moves on.
 */
function QuestionPrompt({ hold }: { hold: QuestionHold }) {
  const [answers, setAnswers] = useState<readonly QuestionAnswer[]>(() => hold.questions.map(() => NO_ANSWER));
  const [sending, setSending] = useState(false);
  const oneClick = hold.questions.length === 1 && !hold.questions[0]!.multiSelect;
  const complete = answers.every(hasChoice);
  const asker = hold.subagent ? `Subagent ${hold.subagent.type || hold.subagent.id}` : "Claude";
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
    if (oneClick) return send([{ options: [label], other: "" }]);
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
        <QuestionField
          key={index}
          question={question}
          answer={answers[index] ?? NO_ANSWER}
          held={held}
          disabled={sending}
          onChoose={(label) => choose(index, label)}
          onTypeOther={(text) => typeOther(index, text)}
        />
      ))}
      {!held ? (
        <p className="hold__fallen-through">Answer in VS Code</p>
      ) : (
        // A lone single-select question is answered by clicking an option, unless Other is used.
        (!oneClick || hasChoice(answers[0] ?? NO_ANSWER)) && (
          <div className="hold__answers">
            <button type="submit" className="hold__answer hold__answer--allow" disabled={sending || !complete}>
              Submit
            </button>
          </div>
        )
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
  const legend = (
    <legend className="question__text">
      {question.header && <span className="question__header">{question.header}</span>}
      {question.question}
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
  return (
    <fieldset className="question__field" disabled={disabled}>
      {legend}
      {question.multiSelect && <p className="question__hint">Choose any</p>}
      <div className="question__options">
        {question.options.map((option) => {
          const chosen = answer.options.includes(option.label);
          return (
            <button
              key={option.label}
              type="button"
              className={`question__option${chosen ? " question__option--chosen" : ""}`}
              aria-pressed={chosen}
              onClick={() => onChoose(option.label)}
            >
              {question.multiSelect && (
                <span className="question__tick" aria-hidden="true">
                  {chosen ? "☑" : "☐"}
                </span>
              )}
              <span className="question__label">{option.label}</span>
              {option.description && <span className="question__description">{option.description}</span>}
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
  return (
    <li className={`session-card session-card--${state}`} style={{ "--session-card-colour": colour } as React.CSSProperties}>
      <div className="session-card__top">
        <button type="button" className="session-card__header" aria-expanded={open} onClick={onToggle}>
          <span className="session-card__initial" aria-hidden="true">
            {label.folder.slice(0, 1).toUpperCase() || "?"}
          </span>
          <span className="session-card__label">
            <span className="session-card__folder">{label.folder || "Unknown folder"}</span>
            {label.prompt && <span className="session-card__prompt">{label.prompt}</span>}
          </span>
          <span className="session-card__state">{STATE_TEXT[state]}</span>
        </button>
        <button
          type="button"
          className="session-card__jump"
          aria-label={`Jump back to ${sessionName} in VS Code`}
          title="Jump back to this Session in VS Code"
          onClick={jumpBack}
        >
          ↗
        </button>
        {/* Offered in every state: a Session whose VS Code was killed never ends, and stays Working or Needs you. */}
        <button
          type="button"
          className="session-card__dismiss"
          aria-label={`Dismiss ${sessionName}`}
          title={
            state === "ended"
              ? "Dismiss. The Session has ended, so its Steps are forgotten."
              : "Dismiss. It comes back if the Session does anything new."
          }
          onClick={onDismiss}
        >
          ×
        </button>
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
      {cards.length > 0 && (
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
