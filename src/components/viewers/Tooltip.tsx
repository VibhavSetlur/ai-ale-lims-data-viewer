'use client';

import React, { useEffect, useId, useLayoutEffect, useState } from 'react';

/**
 * Hover/focus tooltip for cells, rows, and chart points. Non-interactive
 * (pointer-events-none) so it never blocks the element underneath; the
 * wrapped child keeps its own click/keyboard behavior.
 *
 * The wrapper is a plain inline span, so wrapping a table cell or button
 * does not change layout or interaction semantics.
 *
 * Viewport clamp: while open, the bubble is measured and (a) flipped to the
 * opposite side when it would cross the near viewport edge, and (b) shifted
 * horizontally so its rect stays within [8px, vw-8px]. The bubble keeps z-40
 * (below modal z-50) and its existing contrast-safe colors (bg var(--text) /
 * text var(--paper-0)) — no color changes.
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
  const [effSide, setEffSide] = useState(side);
  const [shiftX, setShiftX] = useState(0);
  const id = useId();
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const bubbleRef = React.useRef<HTMLSpanElement | null>(null);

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

  useLayoutEffect(() => {
    if (!open) { setEffSide(side); setShiftX(0); return; }
    const el = bubbleRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let s = effSide;
    if (s === 'top' && r.top < 8) s = 'bottom';
    else if (s === 'bottom' && r.bottom > vh - 8) s = 'top';
    let dx = 0;
    if (r.right > vw - 8) dx -= r.right - (vw - 8);
    if (r.left + dx < 8) dx = 8 - r.left;
    if (s !== effSide) setEffSide(s);
    if (dx !== shiftX) setShiftX(dx);
  }, [open, effSide, side, content]);

  if (content === null || content === undefined || content === '') return <>{children}</>;

  const position = effSide === 'top'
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
          ref={bubbleRef}
          id={id}
          role="tooltip"
          style={{ marginLeft: shiftX }}
          className={`pointer-events-none absolute z-40 max-w-xs whitespace-pre-line rounded-md bg-[var(--text)] px-2 py-1 text-[11px] leading-snug text-[var(--paper-0)] shadow-lg ring-1 ring-[var(--border)] ${position}`}
        >
          {content}
        </span>
      )}
    </span>
  );
}
