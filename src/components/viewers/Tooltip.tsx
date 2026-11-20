'use client';

import React, { useEffect, useId, useState } from 'react';

/**
 * Hover/focus tooltip for cells, rows, and chart points. Non-interactive
 * (pointer-events-none) so it never blocks the element underneath; the
 * wrapped child keeps its own click/keyboard behavior.
 *
 * The wrapper is a plain inline span, so wrapping a table cell or button
 * does not change layout or interaction semantics.
 */
export default function Tooltip({
  content,
  children,
  side = 'top',
  delay = 250,
  className = '',
}: {
  content: React.ReactNode;
  children: React.ReactNode;
  side?: 'top' | 'bottom';
  delay?: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = () => {
    if (timer.current) clearTimeout(timer.current);
    if (delay <= 0) { setOpen(true); return; }
    timer.current = setTimeout(() => setOpen(true), delay);
  };
  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setOpen(false);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  if (content === null || content === undefined || content === '') return <>{children}</>;

  const position = side === 'top'
    ? 'bottom-full left-1/2 mb-1.5 -translate-x-1/2'
    : 'top-full left-1/2 mt-1.5 -translate-x-1/2';

  return (
    <span
      className={`relative inline-flex min-w-0 ${className}`}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      aria-describedby={open ? id : undefined}
    >
      {children}
      {open && (
        <span
          id={id}
          role="tooltip"
          className={`pointer-events-none absolute z-40 max-w-xs whitespace-pre-line rounded-md bg-[var(--text)] px-2 py-1 text-[11px] leading-snug text-[var(--paper-0)] shadow-lg ring-1 ring-[var(--border)] ${position}`}
        >
          {content}
        </span>
      )}
    </span>
  );
}
