'use client';

import { AlertTriangle, Info, RefreshCw, X } from 'lucide-react';

/** Shared presentation only; scientific scope and recovery remain caller-owned. */
export default function ViewerNotice({ title, text, tone = 'info', onRetry, onClearFilters, actionLabel = 'Clear filters', state = 'source-empty' }: {
  title: string;
  text: string;
  tone?: 'info' | 'warn';
  onRetry?: () => void;
  onClearFilters?: () => void;
  actionLabel?: string;
  state?: 'source-empty' | 'filtered-empty' | 'selection-empty' | 'error' | 'partial';
}) {
  const Icon = tone === 'warn' ? AlertTriangle : Info;
  const isError = !!onRetry || state === 'error';
  const recover = (action: () => void) => {
    action();
    // Recovery can remove its button. Keep focus in the persistent main region,
    // without stealing focus when background requests finish.
    requestAnimationFrame(() => {
      const main = document.querySelector<HTMLElement>('[data-viewer-root]') ?? document.querySelector<HTMLElement>('main');
      if (main) { main.tabIndex = -1; main.focus({ preventScroll: true }); }
    });
  };
  const effectiveState = isError ? 'error' : state;
  return (
    <div className="min-h-0 p-3" data-viewer-state={effectiveState}>
      <section role={tone === 'warn' || isError ? 'alert' : 'status'} aria-label={title} aria-live="polite" className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-sm leading-relaxed text-[var(--text-soft)]">
        <h3 className="mb-1 flex items-start gap-2 font-semibold text-[var(--text)]">
          <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{title}
        </h3>
        <p>{text}</p>
        {onRetry && <button type="button" onClick={() => recover(onRetry)} className="lims-btn lims-btn-secondary mt-3"><RefreshCw className="h-4 w-4" aria-hidden="true" />Try again</button>}
        {onClearFilters && <button type="button" onClick={() => recover(onClearFilters)} className="lims-btn lims-btn-secondary mt-3"><X className="h-4 w-4" aria-hidden="true" />{actionLabel}</button>}
      </section>
    </div>
  );
}

export function ViewerLoading({ label }: { label: string }) {
  // Respect prefers-reduced-motion for skeleton animation
  return (
    <section role="status" aria-label={label} aria-busy="true" data-viewer-state="loading" className="min-w-0 p-3 text-sm text-[var(--text-soft)]">
      <p className="mb-3">{label}</p>
      <div aria-hidden="true" className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 motion-reduce:animate-none">
        {Array.from({ length: 6 }, (_, index) => <div key={index} className="lims-skeleton h-6 w-full rounded motion-reduce:animate-none" />)}
      </div>
    </section>
  );
}
