import type { Compatibility, RiskLevel } from '@apicompare/core';
import {
  type ButtonHTMLAttributes,
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from 'react';
import { NavLink } from 'react-router';
import { RequestError } from '../api.js';

export const LABELS: Record<Compatibility, string> = {
  breaking: 'Breaking',
  risky: 'Needs review',
  behavioural: 'Behaviour',
  compatible: 'Compatible',
};

const PATHS: Record<Compatibility, string> = {
  breaking: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm3 9-1 1-2-2-2 2-1-1 2-2-2-2 1-1 2 2 2-2 1 1-2 2Z',
  risky: 'M8 1.5 15.5 14.5H.5L8 1.5Zm-.75 5v4h1.5v-4h-1.5Zm0 5v1.5h1.5v-1.5h-1.5Z',
  behavioural: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-.75 3h1.5v1.5h-1.5V4Zm0 3h1.5v5h-1.5V7Z',
  compatible: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-1.2 10L4 8.2l1-1 1.8 1.8L11 4.8l1 1L6.8 11Z',
};

export function Icon({ kind }: { kind: Compatibility }) {
  return (
    <svg className={`icon ${kind}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[kind]} />
    </svg>
  );
}

export function Status({ kind, children }: { kind: Compatibility; children?: ReactNode }) {
  return (
    <span className="status">
      <Icon kind={kind} />
      {children ?? LABELS[kind]}
    </span>
  );
}

export const Verdict = ({ passed }: { passed: boolean }) => (
  <Status kind={passed ? 'compatible' : 'breaking'}>{passed ? 'Passed' : 'Failed'}</Status>
);

const RISK_KIND: Record<RiskLevel, Compatibility | null> = {
  none: null,
  low: null,
  medium: 'risky',
  high: 'breaking',
  critical: 'breaking',
};

/** The number carries the information, the bar makes a column of them scannable. */
export function Risk({ score, level }: { score: number; level: RiskLevel }) {
  return (
    <span className="risk" title={`Risk ${score} of 100, ${level}`}>
      <span className="risk-score">{score}</span>
      <span className="risk-track" aria-hidden="true">
        <span className={`risk-fill ${RISK_KIND[level] ?? 'neutral'}`} style={{ width: `${score}%` }} />
      </span>
      <span className="muted">{level}</span>
    </span>
  );
}

/** Renders `code` spans in texts of the engine. */
export function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) =>
        // The parts have no identity besides their position, and the text never changes in place.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above.
        i % 2 === 1 ? <code key={i}>{part}</code> : <Fragment key={i}>{part}</Fragment>,
      )}
    </>
  );
}

export function Button({
  variant = 'secondary',
  busy,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'quiet' | 'danger';
  busy?: boolean;
}) {
  return (
    <button type="button" {...props} className={`button ${variant}`} disabled={busy || props.disabled} />
  );
}

/** Connects a label, a hint and an error with a single control. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactElement;
}) {
  const id = useId();
  const control = Children.only(children);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {isValidElement(control) &&
        cloneElement(control as ReactElement<Record<string, unknown>>, {
          id,
          ...(hint !== undefined && { 'aria-describedby': `${id}-hint` }),
        })}
      {hint !== undefined && (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
    </div>
  );
}

export function Problem({ error }: { error: Error | null | undefined }) {
  if (!error) return null;
  return (
    <div className="notice error" role="alert">
      <Icon kind="breaking" />
      <div>
        {error.message}
        {error instanceof RequestError && error.details.length > 0 && (
          <ul>
            {error.details.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** One place for the three states every request has. */
export function Loaded<T>({
  query,
  children,
}: {
  query: { data: T | undefined; error: Error | null };
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return children(query.data);
  if (query.error) return <Problem error={query.error} />;
  return (
    <p className="muted loading" aria-busy="true">
      Loading…
    </p>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children}
    </div>
  );
}

export function Tabs({ items }: { items: { to: string; label: string; end?: boolean }[] }) {
  return (
    <nav className="tabs">
      {items.map(({ to, label, end = false }) => (
        <NavLink key={to} to={to} end={end}>
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

/** Uses the native element, which brings focus handling, Escape and the backdrop. */
export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id={heading}>{title}</h2>
        <Button variant="quiet" onClick={onClose} aria-label="Close">
          ✕
        </Button>
      </header>
      {children}
    </dialog>
  );
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

export function When({ date, precise = false }: { date: string; precise?: boolean }) {
  const value = new Date(date);
  return (
    <time dateTime={date} title={dateTime.format(value)}>
      {(precise ? dateTime : dateOnly).format(value)}
    </time>
  );
}

export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
