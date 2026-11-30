'use client';

import React, { useId, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

/**
 * Accessible disclosure: a one-line summary button (aria-expanded /
 * aria-controls) toggling a labelled region. Collapsed by default; the content
 * is preserved, never removed — expanding reveals it, collapsing hides it.
 * Follows the existing lims-toggle + role="region" pattern used by the sample
 * filters disclosure. State is component-local only (no storage writes).
 */
export default function Collapsible({
  id,
  label,
  summary,
  count,
  defaultOpen = false,
  className = '',
  buttonClassName = '',
  children,
}: {
  id?: string;
  label: string;
  summary?: string;
  count?: number;
  defaultOpen?: boolean;
  className?: string;
  buttonClassName?: string;
  children: React.ReactNode;
}) {
  const autoId = useId();
  const regionId = id ?? `collapsible-${autoId}`;
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        data-on={open}
        className={`lims-toggle ${buttonClassName}`}
        aria-expanded={open}
        aria-controls={regionId}
        title={open ? `Hide ${label}` : `Show ${label}`}
      >
        {label}
        {count !== undefined && (
          <span className="ml-0.5 px-1 rounded-full bg-[var(--accent-600)] text-[var(--on-accent)] text-[9.5px] font-semibold tabular-nums leading-none py-0.5">
            {count}
          </span>
        )}
        {summary && !open && (
          <span className="max-w-[46ch] truncate font-normal text-[var(--text-faint)]">{summary}</span>
        )}
        {open ? <ChevronUp className="w-3 h-3" aria-hidden="true" /> : <ChevronDown className="w-3 h-3" aria-hidden="true" />}
      </button>
      {open && (
        <div id={regionId} role="region" aria-label={label} className="mt-2">
          {children}
        </div>
      )}
    </div>
  );
}
