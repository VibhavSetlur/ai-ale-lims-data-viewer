'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronsUpDown } from 'lucide-react';
import { clsx } from 'clsx';

export interface DatasetTableProps {
  header: string[];
  rows: string[][];
  /** Active search term, used only for highlighting (filtering happens upstream). */
  query?: string;
  emptyMessage?: string;
  className?: string;
  /**
   * Columns whose values are URLs, mapped to the anchor label to render.
   * e.g. `{ Narrative: 'Open narrative' }`.
   */
  linkColumns?: Record<string, string>;
  /** Column names to omit entirely (still present in the source CSV). */
  hiddenColumns?: string[];
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

function numericValue(cell: string): number | null {
  const cleaned = cell.replace(/[,\s]/g, '');
  return NUMERIC.test(cleaned) ? Number(cleaned) : null;
}

function isSequenceColumn(name: string): boolean {
  return /sequence|dna|protein|oligo/i.test(name);
}

/** Split text on every case-insensitive occurrence of `query` for <mark> rendering. */
function highlight(text: string, query: string): React.ReactNode {
  const term = query.trim();
  if (!term) return text;
  const lower = text.toLowerCase();
  const needle = term.toLowerCase();
  const parts: React.ReactNode[] = [];
  let index = 0;
  let match = lower.indexOf(needle);
  let key = 0;
  while (match !== -1) {
    if (match > index) parts.push(text.slice(index, match));
    parts.push(
      <mark key={key} className="rounded-[2px] bg-[var(--accent-100)] px-0.5 text-[var(--text)]">
        {text.slice(match, match + term.length)}
      </mark>,
    );
    key += 1;
    index = match + term.length;
    match = lower.indexOf(needle, index);
  }
  if (index < text.length) parts.push(text.slice(index));
  return parts.length > 0 ? parts : text;
}


function Cell({
  value,
  query,
  mono,
  linkLabel,
}: {
  value: string;
  query: string;
  mono: boolean;
  linkLabel?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  // Collapse when the underlying value changes (sorting/filtering reuses rows).
  useEffect(() => {
    setExpanded(false);
  }, [value]);

  // Measure the clamped box so the toggle only appears when text is actually cut off.
  useEffect(() => {
    const node = boxRef.current;
    if (!node || expanded) return;
    setOverflows(node.scrollHeight > node.clientHeight + 1);
  }, [value, expanded, query]);

  if (!value) return <span className="text-[var(--text-faint)]">—</span>;

  if (linkLabel && /^https?:\/\//i.test(value.trim())) {
    return (
      <a
        href={value.trim()}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 font-medium text-[var(--accent-700)] hover:underline"
        title={value.trim()}
      >
        {linkLabel}
        <ArrowUpRight size={12} aria-hidden />
      </a>
    );
  }

  return (
    <div>
      <div
        ref={boxRef}
        className={clsx(
          mono && 'font-mono text-[11px] leading-5 break-all',
          expanded ? 'max-h-72 overflow-auto pr-1' : 'max-h-[3.75rem] overflow-hidden',
        )}
      >
        {highlight(value, query)}
      </div>
      {(overflows || expanded) && (
        <button
          type="button"
          onClick={() => setExpanded(current => !current)}
          className="mt-1 block text-[11px] font-medium text-[var(--accent-700)] hover:underline"
          aria-expanded={expanded}
        >
          {expanded ? 'Show less' : 'Show full text'}
        </button>
      )}
    </div>
  );
}

export default function DatasetTable({
  header,
  rows,
  query = '',
  emptyMessage,
  className,
  linkColumns,
  hiddenColumns,
}: DatasetTableProps) {
  const [sort, setSort] = useState<{ index: number; direction: 'asc' | 'desc' } | null>(null);

  const visibleColumns = useMemo(
    () => header.map((name, index) => ({ name, index })).filter(column => !hiddenColumns?.includes(column.name)),
    [header, hiddenColumns],
  );

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const { index, direction } = sort;
    const factor = direction === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const left = a[index] ?? '';
      const right = b[index] ?? '';
      const leftNumber = numericValue(left);
      const rightNumber = numericValue(right);
      if (leftNumber !== null && rightNumber !== null) return (leftNumber - rightNumber) * factor;
      if (left === right) return 0;
      if (left === '') return 1;
      if (right === '') return -1;
      return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }) * factor;
    });
  }, [rows, sort]);

  const toggleSort = (index: number) => {
    setSort(current => {
      if (!current || current.index !== index) return { index, direction: 'asc' };
      if (current.direction === 'asc') return { index, direction: 'desc' };
      return null;
    });
  };

  if (header.length === 0) {
    return <p className="p-6 text-sm text-[var(--text-soft)]">{emptyMessage ?? 'No table data.'}</p>;
  }

  return (
    <div className={clsx('min-h-0 overflow-auto', className)}>
      <table className="w-full border-collapse text-left text-[13px]">
        <thead className="sticky top-0 z-10">
          <tr className="lims-thead">
            <th className="w-10 whitespace-nowrap border-b border-[var(--border)] px-2 py-2 text-right text-[11px] font-medium text-[var(--text-faint)]">
              #
            </th>
            {visibleColumns.map(column => {
              const active = sort?.index === column.index;
              return (
                <th
                  key={`${column.name}-${column.index}`}
                  scope="col"
                  aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
                  className="border-b border-[var(--border)] px-2 py-1.5 align-bottom"
                >
                  <button
                    type="button"
                    onClick={() => toggleSort(column.index)}
                    className="group inline-flex items-center gap-1 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--text-soft)] hover:text-[var(--text)]"
                    title={`Sort by ${column.name}`}
                  >
                    {column.name}
                    {active ? (
                      sort.direction === 'asc' ? (
                        <ArrowUp size={11} aria-hidden />
                      ) : (
                        <ArrowDown size={11} aria-hidden />
                      )
                    ) : (
                      <ChevronsUpDown size={11} aria-hidden className="opacity-0 group-hover:opacity-60" />
                    )}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 ? (
            <tr>
              <td colSpan={visibleColumns.length + 1} className="px-3 py-8 text-center text-sm text-[var(--text-soft)]">
                {emptyMessage ?? 'No rows match this search.'}
              </td>
            </tr>
          ) : (
            sorted.map((row, rowIndex) => (
              <tr key={rowIndex} className="border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--surface-2)]">
                <td className="px-2 py-1.5 text-right align-top font-mono text-[10px] text-[var(--text-faint)]">
                  {rowIndex + 1}
                </td>
                {visibleColumns.map((column, position) => (
                  <td
                    key={`${column.name}-${column.index}`}
                    className={clsx(
                      'px-2 py-1.5 align-top',
                      position === 0 ? 'font-medium text-[var(--text)]' : 'text-[var(--text-soft)]',
                    )}
                  >
                    <Cell
                      value={row[column.index] ?? ''}
                      query={query}
                      mono={isSequenceColumn(column.name)}
                      linkLabel={linkColumns?.[column.name]}
                    />
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Case-insensitive substring filter across every cell. */
export function filterRows(rows: string[][], query: string): string[][] {
  const term = query.trim().toLowerCase();
  if (!term) return rows;
  return rows.filter(row => row.some(cell => cell.toLowerCase().includes(term)));
}
