'use client';

import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

/**
 * Controlled, non-modal detail popover. Render inside a `relative` container;
 * the popover anchors to that container's top-right by default.
 *
 * Behavior contract:
 * - closes on Escape and on pointer-down outside the panel (row clicks and
 *   other selection handlers are NOT hijacked — the outside listener only
 *   fires for presses that land outside this panel);
 * - moves focus into the panel on open and restores it to the previously
 *   focused element on close;
 * - `role="dialog"` with `aria-modal="false"` so assistive tech announces it
 *   without trapping the rest of the page.
 */
export default function DetailPopover({
  open,
  onClose,
  title,
  children,
  className = '',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  if (!open) return null;
  return <DetailPopoverPanel onClose={onClose} title={title} className={className}>{children}</DetailPopoverPanel>;
}

function DetailPopoverPanel({
  onClose,
  title,
  children,
  className,
}: {
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  className: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const panel = panelRef.current;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    panel?.focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (panel && e.target instanceof Node && !panel.contains(e.target)) onClose();
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      previouslyFocused?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label={title}
      tabIndex={-1}
      className={`absolute right-0 top-0 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-lg outline-none ${className}`}
    >
      <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2">
        <h3 className="min-w-0 flex-1 truncate text-[12px] font-semibold text-[var(--text)]">{title}</h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close details"
          className="rounded p-0.5 text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="max-h-[60vh] overflow-y-auto px-3 py-2 text-[12px] leading-relaxed text-[var(--text-soft)]">
        {children}
      </div>
    </div>
  );
}
