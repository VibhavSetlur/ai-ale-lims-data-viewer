'use client';

export default function PublishedDatasets() {
  return (
    <article className="h-full overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-6 text-[var(--text)]">
      <p className="lims-label">Project information</p>
      <h2 className="mt-2 text-xl font-semibold">Published Datasets</h2>
      <section className="mt-4 max-w-3xl rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-4">
        <h3 className="font-medium">AI-ALE datasets</h3>
        <p className="mt-1 text-sm text-[var(--text-soft)]">Dataset descriptions and authoritative KBase narrative links are pending.</p>
        <button type="button" disabled className="mt-3 rounded-md border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text-faint)]" aria-disabled="true">
          Dataset access pending
        </button>
      </section>
    </article>
  );
}
