'use client';

import { AlertTriangle, Info } from 'lucide-react';

/** Shared explanatory panel; callers retain ownership of data and recovery. */
export default function ViewerNotice({ title, text, tone = 'info', onRetry }: {
  title: string;
  text: string;
  tone?: 'info' | 'warn';
  onRetry?: () => void;
}) {
  const Icon = tone === 'warn' ? AlertTriangle : Info;
  return (
    <div className="flex-1 min-h-0 p-3">
      <section role={tone === 'warn' ? 'alert' : 'status'} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-sm leading-relaxed text-[var(--text-soft)]">
        <h3 className="mb-1 flex items-start gap-2 font-semibold text-[var(--text)]">
          <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{title}
        </h3>
        <p>{text}</p>
        {onRetry && <button type="button" onClick={onRetry} className="lims-btn mt-3">Try again</button>}
      </section>
    </div>
  );
}
