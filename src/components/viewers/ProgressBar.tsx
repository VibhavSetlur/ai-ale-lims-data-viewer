'use client';

import React from 'react';
import { clampPercent } from './viewerMath';

/**
 * Loading progress indicator for viewer data loads. Determinate when
 * `value` (0..100) is given; indeterminate (animated shimmer) when omitted.
 * Announced via role="progressbar" (aria-busy while indeterminate).
 */
export default function ProgressBar({
  value,
  label = 'Loading data',
  className = '',
}: {
  value?: number;
  label?: string;
  className?: string;
}) {
  const pct = clampPercent(value);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-busy={pct === undefined}
      className={`flex items-center gap-2 ${className}`}
    >
      <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--surface-3)]">
        <div
          className={
            pct === undefined
              ? 'h-full w-1/3 animate-pulse rounded-full bg-[var(--accent-500)] motion-reduce:animate-none'
              : 'h-full rounded-full bg-[var(--accent-500)] transition-[width] duration-200 motion-reduce:transition-none'
          }
          style={pct === undefined ? undefined : { width: `${pct}%` }}
        />
      </div>
      {pct !== undefined && (
        <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-faint)]">{Math.round(pct)}%</span>
      )}
    </div>
  );
}
