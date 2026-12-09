'use client';

import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Hover/focus tooltip for cells, rows, chart points, and sidebar rail icons.
 * Non-interactive (pointer-events-none) so it never blocks the element
 * underneath; the wrapped child keeps its own click/keyboard behavior.
 *
 * The wrapper is a plain inline span, so wrapping a table cell or button
 * does not change layout or interaction semantics.
 *
 * Viewport clamp: while open, the bubble is measured and (a) flipped to the
 * opposite side when it would cross the near viewport edge, and (b) shifted
 * so its rect stays within [8px, vw-8px] x [8px, vh-8px]. The bubble keeps
 * z-40 (below modal z-50) and its existing contrast-safe colors
 * (bg var(--text) / text var(--paper-0)) — no color changes.
 *
 * `portal` renders the bubble into document.body with fixed positioning.
 * Use it inside overflow-hidden/scroll ancestors (the collapsed sidebar rail)
 * where an absolutely positioned bubble would be clipped to a sliver.
 */
export default function Tooltip({
  content,
  children,
  side = 'top',
  delay = 250,
  className = '',
  portal = false,
}: {
  content: React.ReactNode;
  children: React.ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  delay?: number;
  className?: string;
  /** Escape overflow/scroll clipping by rendering the bubble in a body portal. */
  portal?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [effSide, setEffSide] = useState(side);
  const [shiftX, setShiftX] = useState(0);
  const [shiftY, setShiftY] = useState(0);
  const [fixedPos, setFixedPos] = useState<{ left: number; top: number } | null>(null);
  const id = useId();
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const bubbleRef = useRef<HTMLSpanElement | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);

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

  const placeFixed = useCallback(() => {
    const anchor = anchorRef.current;
    const bubble = bubbleRef.current;
    if (!anchor || !bubble) return;
    const a = anchor.getBoundingClientRect();
    const b = bubble.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    let s = side;
    if (s === 'right' && a.right + gap + b.width > vw - 8) s = 'left';
    else if (s === 'left' && a.left - gap - b.width < 8) s = 'right';
    else if (s === 'bottom' && a.bottom + gap + b.height > vh - 8) s = 'top';
    else if (s === 'top' && a.top - gap - b.height < 8) s = 'bottom';
    let left: number;
    let top: number;
    if (s === 'right') { left = a.right + gap; top = a.top + a.height / 2 - b.height / 2; }
    else if (s === 'left') { left = a.left - gap - b.width; top = a.top + a.height / 2 - b.height / 2; }
    else if (s === 'bottom') { left = a.left + a.width / 2 - b.width / 2; top = a.bottom + gap; }
    else { left = a.left + a.width / 2 - b.width / 2; top = a.top - gap - b.height; }
    left = Math.min(Math.max(left, 8), vw - 8 - b.width);
    top = Math.min(Math.max(top, 8), vh - 8 - b.height);
    setFixedPos(prev => (prev && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.top - top) < 0.5 ? prev : { left, top }));
  }, [side]);

  useLayoutEffect(() => {
    if (!open) { setEffSide(side); setShiftX(0); setShiftY(0); return; }
    if (portal) return;
    const el = bubbleRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let s = effSide;
    if (s === 'top' && r.top < 8) s = 'bottom';
    else if (s === 'bottom' && r.bottom > vh - 8) s = 'top';
    else if (s === 'right' && r.right > vw - 8) s = 'left';
    else if (s === 'left' && r.left < 8) s = 'right';
    let dx = 0;
    let dy = 0;
    if (s === 'top' || s === 'bottom') {
      if (r.right > vw - 8) dx -= r.right - (vw - 8);
      if (r.left + dx < 8) dx = 8 - r.left;
    } else {
      if (r.bottom > vh - 8) dy -= r.bottom - (vh - 8);
      if (r.top + dy < 8) dy = 8 - r.top;
    }
    if (s !== effSide) setEffSide(s);
    if (dx !== shiftX) setShiftX(dx);
    if (dy !== shiftY) setShiftY(dy);
  }, [open, effSide, side, content, portal]);

  // Portal placement: measure the anchor and bubble, then pin the bubble in
  // viewport coordinates. Re-run on scroll/resize so it stays attached.
  useLayoutEffect(() => {
    if (!open || !portal) { setFixedPos(null); return; }
    placeFixed();
    const onMove = () => placeFixed();
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open, portal, placeFixed, content]);

  if (content === null || content === undefined || content === '') return <>{children}</>;

  const position =
    effSide === 'top' ? 'bottom-full left-1/2 mb-1.5 -translate-x-1/2'
    : effSide === 'bottom' ? 'top-full left-1/2 mt-1.5 -translate-x-1/2'
    : effSide === 'right' ? 'left-full top-1/2 ml-1.5 -translate-y-1/2'
    : 'right-full top-1/2 mr-1.5 -translate-y-1/2';

  const bubble = (
    <span
      ref={bubbleRef}
      id={id}
      role="tooltip"
      style={portal
        ? { position: 'fixed', left: fixedPos?.left ?? -9999, top: fixedPos?.top ?? -9999 }
        : { marginLeft: shiftX, marginTop: shiftY }}
      className={portal
        ? 'pointer-events-none z-40 max-w-xs whitespace-pre-line rounded-md bg-[var(--text)] px-2 py-1 text-[11px] leading-snug text-[var(--paper-0)] shadow-lg ring-1 ring-[var(--border)]'
        : `pointer-events-none absolute z-40 max-w-xs whitespace-pre-line rounded-md bg-[var(--text)] px-2 py-1 text-[11px] leading-snug text-[var(--paper-0)] shadow-lg ring-1 ring-[var(--border)] ${position}`}
    >
      {content}
    </span>
  );

  return (
    <span
      ref={anchorRef}
      className={`relative inline-flex min-w-0 ${className}`}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      aria-describedby={open ? id : undefined}
    >
      {children}
      {open && (portal && typeof document !== 'undefined' ? createPortal(bubble, document.body) : bubble)}
    </span>
  );
}
