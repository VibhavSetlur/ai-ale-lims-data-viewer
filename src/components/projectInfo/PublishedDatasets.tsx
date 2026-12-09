'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, ArrowLeft, ArrowUpRight, Check, Copy, Download, FileText, Search, X,
} from 'lucide-react';
import { clsx } from 'clsx';
import DatasetTable, { filterRows } from './DatasetTable';
import {
  DATASETS,
  NARRATIVE_URL,
  type DatasetDefinition,
  type DatasetManifest,
  type DatasetPaper,
  type DatasetTableMeta,
  citationLine,
  datasetFileUrl,
  loadManifest,
  loadPaper,
  loadTableCsv,
  shortAuthorList,
} from '../../lib/publishedDataset';

type DatasetTab = 'overview' | 'browse' | 'wgs';

const TABS: { id: DatasetTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'browse', label: 'Browse' },
  { id: 'wgs', label: 'WGS' },
];

interface CsvState {
  header: string[];
  rows: string[][];
}

function useTableCsv(slug: string, file: string | null) {
  const [data, setData] = useState<CsvState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!file) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadTableCsv(slug, file)
      .then(parsed => {
        if (cancelled) return;
        setData(parsed);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setData(null);
        setError(cause instanceof Error ? cause.message : String(cause));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, file]);

  return { data, error, loading };
}

function StatusChip({ status }: { status: string }) {
  return (
    <span className="lims-chip lims-chip-accent" title="Publication status reported by the authors">
      {status}
    </span>
  );
}

function OverviewPanel({
  dataset,
  manifest,
  paper,
}: {
  dataset: DatasetDefinition;
  manifest: DatasetManifest | null;
  paper: DatasetPaper | null;
}) {
  const [copied, setCopied] = useState(false);
  const citation = paper ? citationLine(paper) : '';

  const copyCitation = useCallback(async () => {
    if (!citation) return;
    try {
      await navigator.clipboard.writeText(citation);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }, [citation]);

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto grid max-w-5xl gap-4 py-1">
        <section className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--text)]">Citation</h3>
            <button type="button" onClick={copyCitation} className="lims-toolbtn" disabled={!citation}>
              {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
              {copied ? 'Copied' : 'Copy citation'}
            </button>
          </div>
          <p className="mt-2 text-sm leading-6 text-[var(--text)]">{citation || 'Citation loading…'}</p>
          <p className="mt-3 rounded border border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-xs leading-5 text-[var(--text-soft)]">
            The article is in review. Journal, volume, page range and DOI are placeholders and will be replaced
            when the final version is published.
          </p>
          {paper?.doi && (
            <p className="mt-2 text-xs text-[var(--text-soft)]">
              DOI:{' '}
              <a
                href={`https://doi.org/${paper.doi}`}
                target="_blank"
                rel="noreferrer"
                className="text-[var(--accent-700)] hover:underline"
              >
                {paper.doi}
              </a>
            </p>
          )}
        </section>

        <section className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-5">
          <h3 className="text-sm font-semibold text-[var(--text)]">Abstract</h3>
          {paper?.abstract ? (
            <div className="mt-2 space-y-3 text-sm leading-6 text-[var(--text-soft)]">
              {paper.abstract
                .split(/\n{2,}/)
                .filter(Boolean)
                .map((paragraph, index) => (
                  <p key={index}>{paragraph}</p>
                ))}
            </div>
          ) : (
            <p className="mt-2 text-sm text-[var(--text-soft)]">Abstract loading…</p>
          )}
        </section>

        <div className="grid gap-4 md:grid-cols-2">
          <section className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-5">
            <h3 className="text-sm font-semibold text-[var(--text)]">Authors</h3>
            {paper?.authors?.length ? (
              <ul className="mt-2 space-y-1 text-sm text-[var(--text-soft)]">
                {paper.authors.map(author => (
                  <li key={author}>{author}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-[var(--text-soft)]">Author list loading…</p>
            )}
            {paper?.affiliations?.length ? (
              <>
                <h4 className="mt-4 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
                  Affiliations
                </h4>
                <ul className="mt-1 space-y-1 text-xs leading-5 text-[var(--text-soft)]">
                  {paper.affiliations.map(affiliation => (
                    <li key={affiliation}>{affiliation}</li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>

          <section className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-5">
            <h3 className="text-sm font-semibold text-[var(--text)]">Data files</h3>
            <ul className="mt-2 space-y-2 text-sm">
              {dataset.supportingInformation && (
                <li>
                  <a
                    href={datasetFileUrl(dataset.slug, dataset.supportingInformation)}
                    download
                    className="inline-flex items-center gap-2 text-[var(--accent-700)] hover:underline"
                  >
                    <FileText size={14} aria-hidden />
                    Supporting information (PDF)
                  </a>
                </li>
              )}
              <li>
                <a
                  href={NARRATIVE_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 text-[var(--accent-700)] hover:underline"
                >
                  <ArrowUpRight size={14} aria-hidden />
                  KBase narrative — WGS of the evolved isolates
                </a>
              </li>
            </ul>
            <p className="mt-3 text-xs leading-5 text-[var(--text-soft)]">
              Every supplementary table is also available as an individual CSV from the{' '}
              <span className="font-medium text-[var(--text)]">Browse</span> tab
              {manifest?.tables.length ? ` (${manifest.tables.length} files)` : ''}.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}

function BrowsePanel({ dataset, manifest }: { dataset: DatasetDefinition; manifest: DatasetManifest }) {
  const tables = manifest.tables;
  const [selectedId, setSelectedId] = useState<string>(tables[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  const selected: DatasetTableMeta | undefined = useMemo(
    () => tables.find(table => table.id === selectedId) ?? tables[0],
    [tables, selectedId],
  );
  const { data, error, loading } = useTableCsv(dataset.slug, selected?.file ?? null);
  const filtered = useMemo(() => (data ? filterRows(data.rows, query) : []), [data, query]);

  useEffect(() => {
    setQuery('');
  }, [selectedId]);

  return (
    <div className="flex min-h-0 flex-1 gap-3">
      <aside className="hidden w-60 shrink-0 flex-col overflow-auto rounded-md border border-[var(--border)] bg-[var(--surface)] md:flex">
        <p className="border-b border-[var(--border)] px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
          Supplementary tables
        </p>
        <ul className="p-1">
          {tables.map(table => (
            <li key={table.id}>
              <button
                type="button"
                onClick={() => setSelectedId(table.id)}
                aria-current={selected?.id === table.id ? 'true' : undefined}
                className={clsx(
                  'w-full rounded px-2 py-1.5 text-left text-xs leading-5 transition-colors',
                  selected?.id === table.id
                    ? 'bg-[var(--accent-50)] font-medium text-[var(--accent-700)]'
                    : 'text-[var(--text-soft)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]',
                )}
              >
                <span className="block truncate">{table.label}</span>
                <span className="block text-[10px] text-[var(--text-faint)]">
                  {table.pages ? `p. ${table.pages} · ` : ''}
                  {typeof table.rows === 'number' ? `${table.rows} rows` : 'CSV'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
          <label className="sr-only" htmlFor="dataset-table-select">
            Supplementary table
          </label>
          <select
            id="dataset-table-select"
            value={selected?.id ?? ''}
            onChange={event => setSelectedId(event.target.value)}
            className="lims-select max-w-[16rem] md:hidden"
          >
            {tables.map(table => (
              <option key={table.id} value={table.id}>
                {table.label}
              </option>
            ))}
          </select>

          <div className="relative min-w-[12rem] flex-1">
            <Search
              size={13}
              aria-hidden
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-faint)]"
            />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="Search this table…"
              aria-label={`Search ${selected?.label ?? 'table'}`}
              className="lims-input w-full pl-7 pr-7 text-xs"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-faint)] hover:text-[var(--text)]"
                aria-label="Clear search"
              >
                <X size={12} aria-hidden />
              </button>
            )}
          </div>

          <span className="whitespace-nowrap text-[11px] text-[var(--text-soft)]" aria-live="polite">
            {data ? `${filtered.length.toLocaleString()} of ${data.rows.length.toLocaleString()} rows` : ''}
          </span>

          {selected && (
            <a
              href={datasetFileUrl(dataset.slug, selected.file)}
              download
              className="lims-toolbtn"
              title={`Download ${selected.label} as CSV`}
            >
              <Download size={12} aria-hidden />
              CSV
            </a>
          )}
        </div>

        {selected?.caption && (
          <p className="px-1 text-[11px] leading-5 text-[var(--text-soft)]">
            <span className="font-medium text-[var(--text)]">{selected.label}</span>
            {' — '}
            {selected.caption}
            {selected.pages ? ` (supporting information p. ${selected.pages})` : ''}
          </p>
        )}

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface)]">
          {error ? (
            <div className="flex items-start gap-2 p-4 text-sm text-[var(--text)]" role="alert">
              <AlertCircle size={16} aria-hidden className="mt-0.5 text-[var(--accent-700)]" />
              <div>
                <p className="font-medium">This table could not be loaded.</p>
                <p className="mt-1 text-xs text-[var(--text-soft)]">{error}</p>
              </div>
            </div>
          ) : loading || !data ? (
            <div className="space-y-2 p-4" aria-busy="true" aria-live="polite">
              <span className="sr-only">Loading table…</span>
              {[0, 1, 2, 3, 4, 5].map(row => (
                <div key={row} className="h-4 animate-pulse rounded bg-[var(--surface-2)]" />
              ))}
            </div>
          ) : (
            <DatasetTable
              header={data.header}
              rows={filtered}
              query={query}
              className="flex-1"
              emptyMessage={query ? `No rows match “${query}”.` : 'This table has no rows.'}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function WgsPanel({ dataset, manifest }: { dataset: DatasetDefinition; manifest: DatasetManifest }) {
  const wgs = manifest.wgs;
  const [query, setQuery] = useState('');
  const { data, error, loading } = useTableCsv(dataset.slug, wgs?.file ?? null);
  const filtered = useMemo(() => (data ? filterRows(data.rows, query) : []), [data, query]);
  const narrativeUrl = wgs?.narrativeUrl ?? NARRATIVE_URL;

  if (!wgs) {
    return (
      <p className="p-4 text-sm text-[var(--text-soft)]">
        The whole-genome sequencing strain table is not available for this dataset yet.
      </p>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <p className="text-sm leading-6 text-[var(--text-soft)]">
          {wgs.rows ?? '—'} strains were sequenced by whole-genome sequencing. Each strain links to the public
          KBase narrative that holds the reads and the variant calls:{' '}
          <a
            href={narrativeUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[var(--accent-700)] hover:underline"
          >
            narrative.kbase.us/narrative/275692
            <ArrowUpRight size={12} aria-hidden />
          </a>
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
        <div className="relative min-w-[12rem] flex-1">
          <Search
            size={13}
            aria-hidden
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-faint)]"
          />
          <input
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Search strains…"
            aria-label="Search sequenced strains"
            className="lims-input w-full pl-7 text-xs"
          />
        </div>
        <span className="whitespace-nowrap text-[11px] text-[var(--text-soft)]" aria-live="polite">
          {data ? `${filtered.length.toLocaleString()} of ${data.rows.length.toLocaleString()} strains` : ''}
        </span>
        <a href={datasetFileUrl(dataset.slug, wgs.file)} download className="lims-toolbtn" title="Download WGS strains as CSV">
          <Download size={12} aria-hidden />
          CSV
        </a>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface)]">
        {error ? (
          <div className="flex items-start gap-2 p-4 text-sm" role="alert">
            <AlertCircle size={16} aria-hidden className="mt-0.5 text-[var(--accent-700)]" />
            <div>
              <p className="font-medium text-[var(--text)]">The WGS table could not be loaded.</p>
              <p className="mt-1 text-xs text-[var(--text-soft)]">{error}</p>
            </div>
          </div>
        ) : loading || !data ? (
          <div className="space-y-2 p-4" aria-busy="true" aria-live="polite">
            <span className="sr-only">Loading strains…</span>
            {[0, 1, 2, 3, 4].map(row => (
              <div key={row} className="h-4 animate-pulse rounded bg-[var(--surface-2)]" />
            ))}
          </div>
        ) : (
          <DatasetTable
            header={data.header}
            rows={filtered}
            query={query}
            className="flex-1"
            linkColumns={{ Narrative: 'Open narrative' }}
            hiddenColumns={['Mutations identified']}
            emptyMessage={query ? `No strains match “${query}”.` : 'No sequenced strains listed.'}
          />
        )}
      </div>
    </div>
  );
}

function DatasetView({
  dataset,
  manifest,
  paper,
  onBack,
}: {
  dataset: DatasetDefinition;
  manifest: DatasetManifest;
  paper: DatasetPaper | null;
  onBack: () => void;
}) {
  const [tab, setTab] = useState<DatasetTab>('browse');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex(entry => entry.id === tab);
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    else return;
    event.preventDefault();
    setTab(TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div>
        <button type="button" onClick={onBack} className="lims-toolbtn mb-1">
          <ArrowLeft size={12} aria-hidden />
          All published datasets
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={dataset.status} />
          <span className="text-[11px] font-medium uppercase tracking-wide text-[var(--text-faint)]">
            {dataset.name}
          </span>
        </div>
        <h3 className="mt-1 max-w-4xl text-lg font-semibold leading-snug text-[var(--text)]">
          {paper?.title ?? manifest.title ?? dataset.name}
        </h3>
        <p className="mt-1 max-w-4xl text-sm text-[var(--text-soft)]">
          {shortAuthorList(paper?.authors, 4) || 'Author list pending'}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {dataset.supportingInformation && (
            <a
              href={datasetFileUrl(dataset.slug, dataset.supportingInformation)}
              download
              className="lims-btn lims-btn-secondary lims-btn-sm"
            >
              <FileText size={12} aria-hidden />
              Supporting information PDF
              <Download size={12} aria-hidden />
            </a>
          )}
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Dataset sections"
        onKeyDown={onKeyDown}
        className="flex gap-1 border-b border-[var(--border)]"
      >
        {TABS.map((entry, index) => {
          const active = tab === entry.id;
          const count =
            entry.id === 'browse'
              ? manifest.tables.length
              : entry.id === 'wgs'
                ? manifest.wgs?.rows
                : undefined;
          return (
            <button
              key={entry.id}
              ref={node => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={`dataset-tab-${entry.id}`}
              aria-selected={active}
              aria-controls={`dataset-panel-${entry.id}`}
              tabIndex={active ? 0 : -1}
              data-active={active}
              onClick={() => setTab(entry.id)}
              className="lims-tab"
            >
              {entry.label}
              {typeof count === 'number' && count > 0 && (
                <span className="ml-1.5 rounded-full bg-[var(--surface-3)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-soft)]">
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`dataset-panel-${tab}`}
        aria-labelledby={`dataset-tab-${tab}`}
        className="flex min-h-0 flex-1 flex-col"
      >
        {tab === 'overview' && <OverviewPanel dataset={dataset} manifest={manifest} paper={paper} />}
        {tab === 'browse' && <BrowsePanel dataset={dataset} manifest={manifest} />}
        {tab === 'wgs' && <WgsPanel dataset={dataset} manifest={manifest} />}
      </div>
    </div>
  );
}

function useDatasetMeta(slug: string) {
  const [manifest, setManifest] = useState<DatasetManifest | null>(null);
  const [paper, setPaper] = useState<DatasetPaper | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setManifest(null);
    setPaper(null);
    setError(null);
    loadManifest(slug)
      .then(result => {
        if (!cancelled) setManifest(result);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    loadPaper(slug).then(result => {
      if (!cancelled) setPaper(result);
    });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  return { manifest, paper, error };
}

function DatasetCard({
  dataset,
  manifest,
  paper,
  onOpen,
}: {
  dataset: DatasetDefinition;
  manifest: DatasetManifest | null;
  paper: DatasetPaper | null;
  onOpen: () => void;
}) {
  const tableCount = manifest?.tables.length ?? 0;
  const wgsCount = manifest?.wgs?.rows ?? 0;
  const totalRows = manifest?.tables.reduce((sum, table) => sum + (table.rows ?? 0), 0) ?? 0;
  const title = paper?.title ?? manifest?.title ?? dataset.name;

  return (
    <article className="group relative flex flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] transition hover:border-[var(--border-strong)] hover:shadow-[0_4px_18px_rgba(0,0,0,0.07)] focus-within:ring-2 focus-within:ring-[var(--accent-focus)]">
      <button
        type="button"
        onClick={onOpen}
        className="absolute inset-0 z-0 cursor-pointer focus:outline-none"
        aria-label={`Open dataset: ${title}`}
      />
      <div className="pointer-events-none relative z-10 flex flex-1 flex-col gap-2 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={dataset.status} />
          <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
            {dataset.name}
          </span>
        </div>
        <h3 className="line-clamp-3 text-[15px] font-semibold leading-snug text-[var(--text)]">{title}</h3>
        <p className="text-xs text-[var(--text-soft)]">
          {shortAuthorList(paper?.authors, 3) || 'Author list pending'}
        </p>
        <p className="mt-1 line-clamp-3 text-xs leading-5 text-[var(--text-soft)]">{dataset.summary}</p>
      </div>
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-2)] px-4 py-2.5">
        <span className="pointer-events-none text-[11px] text-[var(--text-soft)]">
          {manifest ? `${tableCount} tables · ${wgsCount} strains · ${totalRows.toLocaleString()} rows` : 'Loading…'}
        </span>
        <div className="flex items-center gap-3">
          {dataset.supportingInformation && (
            <a
              href={datasetFileUrl(dataset.slug, dataset.supportingInformation)}
              download
              className="relative z-20 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-700)] hover:underline"
            >
              <Download size={11} aria-hidden />
              SI PDF
            </a>
          )}
          <span className="pointer-events-none inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-700)]">
            Open
            <ArrowUpRight
              size={12}
              aria-hidden
              className="transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
            />
          </span>
        </div>
      </div>
    </article>
  );
}

function DatasetCardLoader({ dataset, onOpen }: { dataset: DatasetDefinition; onOpen: () => void }) {
  const { manifest, paper } = useDatasetMeta(dataset.slug);
  return <DatasetCard dataset={dataset} manifest={manifest} paper={paper} onOpen={onOpen} />;
}

function DatasetDetailPage({ slug, onBack }: { slug: string; onBack: () => void }) {
  const dataset = DATASETS.find(entry => entry.slug === slug) ?? DATASETS[0];
  const { manifest, paper, error } = useDatasetMeta(slug);

  if (manifest) {
    return <DatasetView dataset={dataset} manifest={manifest} paper={paper} onBack={onBack} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <button type="button" onClick={onBack} className="lims-toolbtn self-start">
        <ArrowLeft size={12} aria-hidden />
        All published datasets
      </button>
      {error ? (
        <div className="rounded-md border border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-5">
          <p className="text-sm font-medium text-[var(--text)]">This dataset is still being prepared.</p>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-[var(--text-soft)]">
            The publication metadata and supplementary tables for {dataset.name} are not installed in this build
            yet. They will appear here once the dataset files are added under{' '}
            <code className="rounded bg-[var(--surface-3)] px-1 py-0.5 font-mono text-[11px]">
              public/data/project_information/{dataset.slug}/
            </code>
            .
          </p>
          <details className="mt-2">
            <summary className="cursor-pointer text-[11px] text-[var(--text-faint)]">Technical detail</summary>
            <p className="mt-1 font-mono text-[11px] text-[var(--text-faint)]">{error}</p>
          </details>
        </div>
      ) : (
        <div className="space-y-3" aria-busy="true" aria-live="polite">
          <span className="sr-only">Loading published dataset…</span>
          <div className="h-6 w-2/3 animate-pulse rounded bg-[var(--surface-2)]" />
          <div className="h-4 w-1/3 animate-pulse rounded bg-[var(--surface-2)]" />
          <div className="h-10 animate-pulse rounded bg-[var(--surface-2)]" />
          <div className="h-64 animate-pulse rounded bg-[var(--surface-2)]" />
        </div>
      )}
    </div>
  );
}

export default function PublishedDatasets() {
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <article className="flex h-full min-h-0 flex-col rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text)]">
      {selected ? (
        <DatasetDetailPage slug={selected} onBack={() => setSelected(null)} />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <header>
            <p className="lims-label">Project information</p>
            <h2 className="mt-1 text-xl font-semibold">Published Datasets</h2>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-[var(--text-soft)]">
              Peer-reviewed AI-ALE publications with their supplementary tables — browsable per table, searchable,
              and downloadable as individual CSV files.
            </p>
          </header>

          <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {DATASETS.map(dataset => (
              <DatasetCardLoader
                key={dataset.slug}
                dataset={dataset}
                onOpen={() => setSelected(dataset.slug)}
              />
            ))}
          </div>

          <p className="mt-4 text-xs text-[var(--text-soft)]">
            More published datasets will be added here as the project releases them.
          </p>
        </div>
      )}
    </article>
  );
}
