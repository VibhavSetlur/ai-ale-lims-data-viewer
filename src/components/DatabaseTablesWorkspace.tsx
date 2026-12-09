'use client';

import React, { useMemo, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Database, Search, Table2, X } from 'lucide-react';
import { clsx } from 'clsx';
import DataTable from './DataTable';

export interface TableInfo {
  name: string;
  rowCount: number;
}

// Older mirrors remain reachable, but follow canonical tables in the directory.
const LEGACY_TABLES = new Set<string>(['Seqsamples', 'Seqorders', 'dgoA_alleles_old']);
const isLegacyTable = (name: string) => LEGACY_TABLES.has(name);

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return n.toLocaleString();
}

interface DatabaseTablesWorkspaceProps {
  tables: TableInfo[];
  activeTable: string;
  onSelectTable: (name: string) => void;
  tablesLoading: boolean;
  dbConnected: boolean;
  dataModeEpoch: number;
  profileLabel: string;
}

/** The table directory and data grid belong to this page, not the global nav. */
export default function DatabaseTablesWorkspace({
  tables,
  activeTable,
  onSelectTable,
  tablesLoading,
  dbConnected,
  dataModeEpoch,
  profileLabel,
}: DatabaseTablesWorkspaceProps) {
  const [filter, setFilter] = useState('');
  const [directoryOpen, setDirectoryOpen] = useState(true);

  const filteredTables = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const matching = q ? tables.filter(table => table.name.toLowerCase().includes(q)) : tables;
    return [...matching].sort((a, b) => Number(isLegacyTable(a.name)) - Number(isLegacyTable(b.name)));
  }, [tables, filter]);

  const totalRows = useMemo(
    () => tables.reduce((sum, table) => sum + (table.rowCount || 0), 0),
    [tables],
  );
  const active = tables.find(table => table.name === activeTable);

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <section
        aria-label="Database table directory"
        className="shrink-0 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]"
        style={{ boxShadow: 'var(--shadow-sm)' }}
      >
        <div className="flex flex-wrap items-center gap-3 border-b border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[var(--accent-50)] text-[var(--accent-700)]">
            <Database className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h1 className="text-[15px] font-semibold leading-tight text-[var(--text)]">Database Tables</h1>
            <p className="mt-0.5 text-[11.5px] text-[var(--text-soft)]" aria-live="polite">
              {tablesLoading
                ? `Loading ${profileLabel.toLowerCase()} table inventory…`
                : `${tables.length.toLocaleString()} ${tables.length === 1 ? 'table' : 'tables'} · ${formatCount(totalRows)} rows · ${profileLabel}`}
              {active && !tablesLoading ? <span className="text-[var(--text-faint)]"> · viewing {active.name}</span> : null}
            </p>
          </div>
          <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2">
            <div className="relative w-full min-w-[160px] max-w-[280px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-faint)]" />
              <input
                type="search"
                aria-label="Filter database tables"
                placeholder="Filter tables…"
                value={filter}
                onChange={event => setFilter(event.target.value)}
                className="lims-input pl-8 pr-7"
              />
              {filter && (
                <button
                  type="button"
                  onClick={() => setFilter('')}
                  aria-label="Clear table filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setDirectoryOpen(open => !open)}
              aria-expanded={directoryOpen}
              aria-controls="database-table-directory"
              className="lims-toolbtn shrink-0"
            >
              {directoryOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              {directoryOpen ? 'Hide tables' : 'Show tables'}
            </button>
          </div>
        </div>

        {directoryOpen && (
          <div id="database-table-directory" className="max-h-[240px] overflow-y-auto p-2.5">
            {!dbConnected && (
              <div role="status" className="mb-2 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11.5px] text-amber-800">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>Database connection unavailable. Table counts may be stale.</span>
              </div>
            )}
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
              {filteredTables.map(table => {
                const isActive = table.name === activeTable;
                const legacy = isLegacyTable(table.name);
                return (
                  <button
                    key={table.name}
                    type="button"
                    onClick={() => onSelectTable(table.name)}
                    aria-pressed={isActive}
                    title={`${table.name} — ${table.rowCount.toLocaleString()} rows${legacy ? ' (legacy / superseded table)' : ''}`}
                    className={clsx(
                      'group flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-2 text-left transition-colors',
                      isActive
                        ? 'border-[var(--accent-500)] bg-[var(--accent-50)] text-[var(--accent-800)]'
                        : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:bg-[var(--surface-3)]',
                      legacy && !isActive && 'opacity-70',
                    )}
                  >
                    <Table2 className={clsx('h-3.5 w-3.5 shrink-0', isActive ? 'opacity-80' : 'opacity-55')} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-medium lims-id">{table.name}</span>
                      <span className="mt-0.5 block text-[10.5px] tabular-nums text-[var(--text-faint)]">
                        {table.rowCount > 0 ? `${formatCount(table.rowCount)} rows` : 'empty'}{legacy ? ' · legacy' : ''}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            {filteredTables.length === 0 && (
              <div className="px-2 py-6 text-center text-[12px] text-[var(--text-soft)]">
                {tablesLoading ? 'Loading tables…' : tables.length === 0 ? 'No tables in this data profile.' : `No tables match “${filter.trim()}”.`}
              </div>
            )}
          </div>
        )}
      </section>

      <section aria-label="Selected table data" className="min-h-0 flex-1">
        {activeTable && tables.some(table => table.name === activeTable) ? (
          <DataTable key={`${activeTable}:${dataModeEpoch}`} tableName={activeTable} />
        ) : (
          <div
            className="flex h-full flex-col items-center justify-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm text-[var(--text-soft)]"
            style={{ boxShadow: 'var(--shadow-sm)' }}
          >
            <Database className="h-10 w-10 text-[var(--ink-300)]" />
            <p>
              {tablesLoading
                ? 'Loading the active data profile…'
                : tables.length === 0
                  ? 'No tables found for this data profile. Check the database connection.'
                  : 'Choose a table above to browse its rows.'}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
