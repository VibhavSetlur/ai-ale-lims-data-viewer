'use client';

export default function ProjectTeam() {
  return (
    <article className="h-full overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-6 text-[var(--text)]">
      <p className="lims-label">Project information</p>
      <h2 className="mt-2 text-xl font-semibold">Project Team</h2>
      <p className="mt-3 text-sm text-[var(--text-soft)]" role="status">
        Team affiliations, membership, and approved institutional materials are pending confirmation.
      </p>
    </article>
  );
}
