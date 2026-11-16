'use client';

export default function ProjectOverview() {
  return (
    <article className="h-full overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-6 text-[var(--text)]">
      <p className="lims-label">Project information</p>
      <h2 className="mt-2 text-xl font-semibold">AI-ALE Project Overview</h2>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--text-soft)]">
        Project overview content and the research workflow figure are pending approved project materials.
        This page will be updated when authoritative descriptions and assets are available.
      </p>
      <section className="mt-6 grid gap-3 md:grid-cols-2" aria-label="Demonstration projects">
        <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-4">
          <h3 className="font-medium">dgoA demonstration</h3>
          <p className="mt-1 text-sm text-[var(--text-soft)]">Project description pending approved content.</p>
        </div>
        <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-4">
          <h3 className="font-medium">verAB demonstration</h3>
          <p className="mt-1 text-sm text-[var(--text-soft)]">Project description pending approved content.</p>
        </div>
      </section>
      <p className="mt-6 border-t border-[var(--border)] pt-4 text-xs text-[var(--text-soft)]">
        Funding acknowledgement and program details pending confirmation.
      </p>
    </article>
  );
}
