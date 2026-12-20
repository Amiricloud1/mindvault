import React, { useEffect, useId, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

// Tracks currently mounted modal dialog nodes so nested dialogs only let the
// topmost modal handle Escape/Tab/focus containment.
const openModalStack: HTMLElement[] = [];
let savedBodyOverflow: string | null = null;

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.hidden || el.tabIndex < 0) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest('[hidden], [aria-hidden="true"]')) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return true;
  });
}

export interface ModalDialogProps {
  /** Dialog heading text (rendered inside an <h2> linked via aria-labelledby). */
  title: React.ReactNode;
  /** Optional explicit id for the dialog heading. Defaults to a unique useId(). */
  titleId?: string;
  /** Optional id of the element describing the dialog content (aria-describedby). */
  describedBy?: string;
  /** Called when the dialog requests close via Escape, backdrop click, or close button. */
  onClose: () => void;
  /**
   * Blocks Escape, backdrop click, and disables the header close button
   * (e.g., while a blockchain transaction or file upload is in progress).
   */
  preventClose?: boolean;
  /** Accessible label for the header close button (defaults to "Close"). */
  closeLabel?: string;
  /**
   * When true, omits the default header row; the caller must render a heading
   * with `id={titleId}` inside children (or `title` is rendered as an sr-only heading).
   */
  hideHeader?: boolean;
  /** Tailwind max-width class for the dialog panel (defaults to "max-w-md"). */
  maxWidthClassName?: string;
  /** Extra classes for the dialog heading. */
  titleClassName?: string;
  /** Extra classes for the dialog panel. */
  className?: string;
  children: React.ReactNode;
}

/**
 * Shared WCAG 2.1 AA accessible dialog primitive:
 * - role="dialog", aria-modal="true", aria-labelledby, optional aria-describedby
 * - Tab / Shift+Tab focus trapping & focus-escape containment
 * - Escape-to-close (disabled when preventClose=true)
 * - Backdrop click-to-close (disabled when preventClose=true)
 * - Automatic focus restoration to the triggering element on unmount
 * - Body scroll lock while mounted
 */
export function ModalDialog({
  title,
  titleId,
  describedBy,
  onClose,
  preventClose = false,
  closeLabel = "Close",
  hideHeader = false,
  maxWidthClassName = "max-w-md",
  titleClassName = "text-lg font-semibold text-gray-900 dark:text-gray-100",
  className = "",
  children,
}: ModalDialogProps) {
  const generatedTitleId = useId();
  const resolvedTitleId = titleId ?? generatedTitleId;
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const preventCloseRef = useRef(preventClose);

  onCloseRef.current = onClose;
  preventCloseRef.current = preventClose;

  // Mount lifecycle: save previous focus, lock scroll, register on modal stack,
  // move initial focus into the dialog, and restore focus + scroll on unmount.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (openModalStack.length === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    openModalStack.push(dialog);

    // Only move focus if a descendant hasn't already claimed focus (e.g. via autoFocus).
    if (!dialog.contains(document.activeElement)) {
      const focusables = getFocusableElements(dialog);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        dialog.focus();
      }
    }

    const isTopmost = () => openModalStack[openModalStack.length - 1] === dialog;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isTopmost()) return;

      if (e.key === "Escape") {
        if (!preventCloseRef.current) {
          e.preventDefault();
          onCloseRef.current();
        }
        return;
      }

      if (e.key === "Tab") {
        const focusables = getFocusableElements(dialog);
        if (focusables.length === 0) {
          e.preventDefault();
          dialog.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (!dialog.contains(active) || active === dialog || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!dialog.contains(active) || active === dialog || active === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    const handleFocusIn = (e: FocusEvent) => {
      if (!isTopmost()) return;
      if (e.target instanceof Node && !dialog.contains(e.target)) {
        const focusables = getFocusableElements(dialog);
        if (focusables.length > 0) {
          focusables[0].focus();
        } else {
          dialog.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("focusin", handleFocusIn);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("focusin", handleFocusIn);

      const idx = openModalStack.lastIndexOf(dialog);
      if (idx !== -1) openModalStack.splice(idx, 1);

      if (openModalStack.length === 0 && savedBodyOverflow !== null) {
        document.body.style.overflow = savedBodyOverflow;
        savedBodyOverflow = null;
      }

      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, []);

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!preventClose && e.target === e.currentTarget) {
      onClose();
    }
  };

  const handleCloseButton = () => {
    if (!preventClose) {
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={resolvedTitleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        className={`relative w-full ${maxWidthClassName} rounded-2xl bg-white p-6 shadow-xl outline-none dark:bg-gray-800 ${className}`}
      >
        {hideHeader ? (
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              onClick={handleCloseButton}
              aria-label={closeLabel}
              disabled={preventClose}
              className="rounded-full p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-gray-700 dark:hover:text-gray-300"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-5 w-5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        ) : (
          <div className="mb-4 flex items-center justify-between gap-4">
            <h2 id={resolvedTitleId} className={titleClassName}>
              {title}
            </h2>
            <button
              type="button"
              onClick={handleCloseButton}
              aria-label={closeLabel}
              disabled={preventClose}
              className="rounded-full p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-gray-700 dark:hover:text-gray-300"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-5 w-5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
