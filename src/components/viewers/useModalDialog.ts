'use client';

import { useEffect, useRef } from 'react';

/**
 * Modal dialog contract (mirrors DetailPopover.tsx:49-70):
 *  - Escape closes the dialog,
 *  - on open, focus moves into the dialog (first focusable element, else the
 *    dialog panel itself with tabIndex=-1),
 *  - on close/unmount, focus restores to the element that had focus before.
 *
 * Only one aria-modal dialog is open at a time in this app, so the dialog is
 * located via [role="dialog"][aria-modal="true"] — no ref wiring needed at the
 * call site. The drawer (aria-modal absent) is intentionally not matched.
 */
export function useModalDialog(open: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    // rAF: focus into the dialog once it is mounted and measurable.
    const raf = requestAnimationFrame(() => {
      const dlg = document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
      if (!dlg) return;
      dlg.tabIndex = -1;
      const target = dlg.querySelector<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      (target ?? dlg).focus({ preventScroll: true });
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      cancelAnimationFrame(raf);
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, [open]);
}
