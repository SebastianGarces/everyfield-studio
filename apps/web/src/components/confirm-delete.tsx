import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Icon } from "./ui";

/**
 * The one confirm step before anything is deleted for good. A native modal dialog: focus stays inside, Escape
 * cancels, and focus returns to the button that opened it. With `typeToConfirm`, the delete button stays off until
 * that text is typed (letter case and outer spaces don't matter, as on the server).
 */
export function ConfirmDelete({
  title,
  children,
  confirmLabel,
  pendingLabel,
  typeToConfirm,
  pending,
  error,
  onConfirm,
  onClose,
  testId,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  typeToConfirm?: string;
  pending: boolean;
  error: Error | null;
  onConfirm: (typed: string) => void;
  onClose: () => void;
  testId: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState("");
  const headingId = useId();
  const inputId = useId();
  // No cleanup that calls close(): its `close` event would run onClose, and StrictMode's re-run would shut the
  // dialog as it opens. Unmounting removes the dialog anyway.
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const matches = typeToConfirm == null || typed.trim().toLocaleLowerCase() === typeToConfirm.trim().toLocaleLowerCase();

  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      onCancel={(e) => {
        if (pending) e.preventDefault();
      }}
      onClose={onClose}
      className="m-auto w-[min(34rem,calc(100vw-2rem))] rounded-2xl bg-surface p-0 text-ink shadow-2xl ring-1 ring-line backdrop:bg-black/70 backdrop:backdrop-blur-sm"
      data-testid={testId}
    >
      <form
        method="dialog"
        className="p-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (matches && !pending) onConfirm(typed);
        }}
      >
        <div className="flex items-start gap-3">
          <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-danger/15 text-danger">
            <Icon name="trash" />
          </span>
          <h2 id={headingId} className="pt-1.5 text-lg font-semibold tracking-tight text-balance">
            {title}
          </h2>
        </div>
        <div className="mt-4 space-y-3 text-sm text-muted text-pretty">{children}</div>
        {typeToConfirm != null && (
          <div className="mt-5">
            <label htmlFor={inputId} className="field-label">
              Type <span className="font-semibold">{typeToConfirm}</span> to confirm
            </label>
            <input
              id={inputId}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={pending}
              className="field-input"
              data-testid={`${testId}-input`}
            />
          </div>
        )}
        {error && (
          <p role="alert" className="note-danger mt-4">
            {error.message}
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary px-4 py-2" onClick={() => ref.current?.close()} disabled={pending} autoFocus={typeToConfirm == null}>
            Cancel
          </button>
          <button type="submit" className="btn-danger" disabled={!matches || pending} data-testid={`${testId}-confirm`}>
            {pending ? pendingLabel : confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** "1 clip", "3 clips". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A quoted title ending a sentence: no second mark after one the title already has ("Who Is My Neighbor?"). */
export const quotedEnd = (title: string, mark: "." | "?") => `“${title}”${/[.?!]$/.test(title.trim()) ? "" : mark}`;
