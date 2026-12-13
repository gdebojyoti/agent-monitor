// The overlay's icons, drawn inline so they take the text colour and need no image files.
import type { SessionState } from "../../shared/session-card";

/** Line icons on a 16-unit grid, drawn in the current text colour. */
function LineIcon({ size, weight = 1.4, children }: { size: number; weight?: number; children: React.ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="icon"
    >
      {children}
    </svg>
  );
}

export const JumpBackIcon = () => (
  <LineIcon size={15}>
    <path d="M7 3H4.5A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13h7a1.5 1.5 0 0 0 1.5-1.5V9" />
    <path d="M9.5 3H13v3.5" />
    <path d="M13 3L7.5 8.5" />
  </LineIcon>
);

export const DismissIcon = () => (
  <LineIcon size={15}>
    <path d="M4.5 4.5l7 7" />
    <path d="M11.5 4.5l-7 7" />
  </LineIcon>
);

export const FolderIcon = () => (
  <LineIcon size={13}>
    <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5z" />
  </LineIcon>
);

export const ChevronIcon = () => (
  <LineIcon size={13}>
    <path d="M4 6l4 4 4-4" />
  </LineIcon>
);

export const PlusIcon = () => (
  <LineIcon size={13}>
    <path d="M8 3.5v9" />
    <path d="M3.5 8h9" />
  </LineIcon>
);

export const DenyIcon = () => (
  <LineIcon size={14}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M4.2 11.8l7.6-7.6" />
  </LineIcon>
);

export const AllowIcon = () => (
  <LineIcon size={14}>
    <path d="M3.5 8.5l3 3 6-7" />
  </LineIcon>
);

export const WarningIcon = () => (
  <LineIcon size={15} weight={1.6}>
    <path d="M8 2.2l6 10.6H2z" />
    <path d="M8 6.4v3" />
    <path d="M8 11.3v.1" />
  </LineIcon>
);

export const ClockIcon = () => (
  <LineIcon size={15} weight={1.5}>
    <circle cx="8" cy="8" r="5.8" />
    <path d="M8 4.8V8l2.2 1.4" />
  </LineIcon>
);

/** A Step that succeeded: a tick in the current text colour. */
export const SucceededMark = () => (
  <LineIcon size={12} weight={1.6}>
    <path d="M3.5 8.5l3 3 6-7" />
  </LineIcon>
);

/** The mark cut out of a filled icon: the card's background colour. Colours come from styles.css. */
const CARD_BACKGROUND = "var(--card-background)";
/** A chosen option's mark, and one not chosen. */
const CHOSEN = "var(--text)";
const NOT_CHOSEN = "var(--mark-off)";

/** A Step that failed: a cross in a red disc. */
export function FailedMark() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" className="icon">
      <circle cx="7" cy="7" r="6.5" fill="var(--failed)" />
      <path d="M4.8 4.8l4.4 4.4M9.2 4.8l-4.4 4.4" stroke={CARD_BACKGROUND} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** The icon left of each Session state's word. */
export function StateIcon({ state }: { state: SessionState }) {
  const props = { "aria-hidden": true, width: 12, height: 12, viewBox: "0 0 12 12", className: "icon" } as const;
  switch (state) {
    case "needs-you":
      return (
        <svg {...props}>
          <circle cx="6" cy="6" r="5.5" fill="currentColor" />
          <path d="M6 3.2v3.3" stroke={CARD_BACKGROUND} strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="6" cy="8.6" r="0.85" fill={CARD_BACKGROUND} />
        </svg>
      );
    case "idle":
      return (
        <svg {...props}>
          <circle cx="6" cy="6" r="5.5" fill="currentColor" />
          <path
            d="M3.6 6.2l1.6 1.6 3.2-3.4"
            fill="none"
            stroke={CARD_BACKGROUND}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "working":
      return (
        <svg {...props}>
          <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M6 2.4a3.6 3.6 0 0 1 0 7.2z" fill="currentColor" />
        </svg>
      );
    case "ended":
      return (
        <svg {...props}>
          <circle cx="6" cy="6" r="5.3" fill="var(--ended-mark)" />
          <path d="M4 6h4" stroke={CARD_BACKGROUND} strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
  }
}

/** A single-select option's mark: a ring, filled in once chosen. */
export function RadioMark({ chosen }: { chosen: boolean }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" className="icon">
      <circle cx="8" cy="8" r="6.6" fill="none" stroke={chosen ? CHOSEN : NOT_CHOSEN} strokeWidth="1.5" />
      {chosen && <circle cx="8" cy="8" r="3.4" fill={CHOSEN} />}
    </svg>
  );
}

/** A multi-select option's mark: an empty box, or a filled one with a tick once chosen. */
export function CheckMark({ chosen }: { chosen: boolean }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" className="icon">
      {chosen ? (
        <>
          <rect x="1.5" y="1.5" width="13" height="13" rx="3.5" fill={CHOSEN} />
          <path
            d="M4.6 8.2l2.2 2.2 4.6-4.9"
            fill="none"
            stroke={CARD_BACKGROUND}
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <rect x="2" y="2" width="12" height="12" rx="3.5" fill="none" stroke={NOT_CHOSEN} strokeWidth="1.5" />
      )}
    </svg>
  );
}
