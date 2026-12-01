'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Download, Grid3X3, RotateCcw, Upload, ChevronRight, ChevronLeft, AlertTriangle, Info, X, Check } from 'lucide-react';
import { addCondition, addPlate, allWellIds, assignWell, clearPlate, createEmptyDesign, deleteCondition, deletePlate, duplicatePlateLayout, fillPlateWells, filterFactorOptions, MAX_PLATES, MAX_SNAPSHOTS, MAX_STORE_BYTES, migratePlateDesignStore, occupancySummary, parseDesignJson, parsePipelineCsv, PlateCondition, PlateDesign, PlateDesignStore, PlateDesignSuggestionsResponse, ValidationIssue, replicateNumbers, serializeDesignJson, serializePipelineCsv, serializedStoreBytes, updateCondition, updatePlate, validateDesign, WellId } from '../lib/plateDesign';
import { fetchDataMode } from '../lib/dataMode';
import ViewerNotice, { ViewerLoading } from './ViewerNotice';
import ExportFigureMenu from './ExportFigureMenu';
import Tooltip from './viewers/Tooltip';
import DetailPopover from './viewers/DetailPopover';
import { useDebouncedValue } from './viewers/useDebouncedValue';

const KEY = 'aiale.plateDesign.store.v1';
const COLORS = ['#2563eb', '#d97706', '#059669', '#7c3aed', '#dc2626', '#0891b2', '#be185d', '#4d7c0f', '#6b7280', '#9333ea', '#1e40af', '#9a3412', '#166534', '#5b21b6', '#991b1b', '#155e75', '#9d174d', '#365314', '#374151', '#6b21a8', '#0c4a6e', '#78350f', '#14532d', '#581c87'];
const conditionColor = (index: number) => COLORS[((index % COLORS.length) + COLORS.length) % COLORS.length];
const emptyStore = (): PlateDesignStore => ({ schemaVersion: 1, activeDraft: createEmptyDesign(), snapshots: [] });
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const download = (text: string, name: string, type: string) => { const url = URL.createObjectURL(new Blob([text], { type })); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1_000); };
const fileBase = (value: string) => value.trim().replace(/[^\w.-]+/g, '-') || 'plate-design';
type Step = 1 | 2 | 3 | 4;
type Notice = { text: string; kind: 'success' | 'warning' | 'error' } | null;

export default function PlateDesignWorkspace() {
  const [store, setStore] = useState(emptyStore);
  const [hydrated, setHydrated] = useState(false);
  const [step, setStep] = useState<Step>(1);
  const [conditionId, setConditionId] = useState<string | null>(null);
  const [plateId, setPlateId] = useState<string | null>(null);
  const [undo, setUndo] = useState<PlateDesign[]>([]);
  const [notice, setNotice] = useState<Notice>(null);
  const [badStorage, setBadStorage] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<PlateDesignSuggestionsResponse | null>(null);
  const [suggestionFailed, setSuggestionFailed] = useState(false);
  const [plateFilter, setPlateFilter] = useState('');
  // Debounced (C8): the navigator re-filters per pause, not per keystroke.
  const debouncedPlateFilter = useDebouncedValue(plateFilter, 250);
  const [reviewPage, setReviewPage] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const design = store.activeDraft;
  const issues = useMemo(() => validateDesign(design), [design]);
  const errors = issues.filter(issue => issue.severity === 'error');
  const selectedCondition = design.conditions.find(item => item.id === conditionId) ?? design.conditions[0];
  const selectedPlate = design.plates.find(item => item.id === plateId) ?? design.plates[0];

  const replace = (next: PlateDesign, remember = false) => {
    if (remember) setUndo(items => [...items.slice(-19), design]);
    setStore(current => ({ ...current, activeDraft: next }));
  };

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const parsed = migratePlateDesignStore(JSON.parse(raw));
        if (parsed) {
          setStore(parsed);
        } else {
          setBadStorage(raw);
        }
      }
    } catch {
      setBadStorage(localStorage.getItem(KEY) ?? '');
    } finally {
      setHydrated(true);
    }
  }, []);

  const loadSuggestions = () => {
    setSuggestionFailed(false);
    fetchDataMode('/api/plate-design/factors')
      .then(async response => {
        if (!response.ok) throw new Error();
        return response.json() as Promise<PlateDesignSuggestionsResponse>;
      })
      .then(setSuggestions)
      .catch(() => setSuggestionFailed(true));
  };
  useEffect(() => { const timer = setTimeout(loadSuggestions, 0); return () => clearTimeout(timer); }, []);

  useEffect(() => {
    if (!hydrated || badStorage) return;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(KEY, JSON.stringify(store));
      } catch {
        setNotice({ kind: 'error', text: 'Browser storage failed. The in-memory draft remains available: export JSON now.' });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [store, hydrated, badStorage]);

  if (!hydrated) {
    return <ViewerLoading label="Loading local plate workspace…" />;
  }

  const go = (next: Step) => {
    const blocking = errors.filter(issue => issue.step < next);
    if (blocking.length) {
      const messages = [...new Set(blocking.map(issue => issue.message))];
      setNotice({ kind: 'warning', text: messages.length ? `Cannot continue yet. ${messages.join(' ')}` : 'Complete required work before continuing.' });
      return;
    }
    setStep(next);
  };

  const importFile = async (file: File) => {
    const csv = file.name.toLowerCase().endsWith('.csv');
    if (file.size > (csv ? 5 : 2) * 1024 * 1024) return setNotice({ kind: 'error', text: 'Import file is too large.' });
    try {
      const imported = csv ? parsePipelineCsv(await file.text()) : parseDesignJson(await file.text());
      const warnings = validateDesign(imported).filter(issue => issue.severity === 'warning').length;
      if (!confirm(`Replace the current draft with this ${csv ? 'CSV' : 'JSON'} design? Run: ${imported.runName || 'unnamed'}; ${imported.plates.length} plates; ${imported.conditions.length} conditions; ${occupancySummary(imported).assigned} assigned wells; ${warnings} warnings.`)) return;
      replace({ ...imported, id: crypto.randomUUID(), updatedAt: new Date().toISOString() });
      setUndo([]);
      setPlateId(imported.plates[0]?.id ?? null);
      setConditionId(imported.conditions[0]?.id ?? null);
      setNotice({ kind: 'success', text: 'Imported design replaced the local draft.' });
    } catch (error) {
      setNotice({ kind: 'error', text: `Import failed: ${error instanceof Error ? error.message : 'draft unchanged.'}` });
    }
  };

  const saveSnapshot = () => {
    const name = prompt('Snapshot name')?.trim();
    if (!name) return;
    if (store.snapshots.length >= MAX_SNAPSHOTS || store.snapshots.some(item => item.name.toLowerCase() === name.toLowerCase())) return setNotice({ kind: 'warning', text: `Choose a unique snapshot name. Up to ${MAX_SNAPSHOTS} snapshots are retained.` });
    const next = { ...store, snapshots: [...store.snapshots, { id: crypto.randomUUID(), name, savedAt: new Date().toISOString(), design: clone(design) }] };
    if (serializedStoreBytes(next) > MAX_STORE_BYTES) return setNotice({ kind: 'warning', text: 'Browser storage is nearly full. Export JSON before taking another snapshot.' });
    setStore(next);
    setNotice({ kind: 'success', text: 'Snapshot saved locally.' });
  };

  const jump = (issue: ReturnType<typeof validateDesign>[number]) => {
    if (issue.conditionId) setConditionId(issue.conditionId);
    if (issue.plateId) setPlateId(issue.plateId);
    setStep(issue.step);
  };

  const undoAction = () => {
    if (undo.length) {
      const prev = undo[undo.length - 1];
      setUndo(items => items.slice(0, -1));
      setStore(current => ({ ...current, activeDraft: prev }));
    }
  };

  const exportCsv = () => {
    download(serializePipelineCsv(design), `${fileBase(design.runName)}-pipeline.csv`, 'text/csv');
  };

  return (
    <div className="flex-1 min-h-0 bg-[var(--surface-2)]" data-viewer-root="plate-design">
      <section className="h-full flex flex-col lims-surface rounded-xl p-4 shadow-sm">
        <header className="border-b border-[var(--border)] pb-3 flex-shrink-0">
          <div className="flex flex-wrap justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Grid3X3 className="h-5 w-5 text-[var(--accent-600)]" aria-hidden="true" />
                <h2 className="text-lg font-semibold">Plate Design</h2>
                <span className="rounded bg-[var(--surface-3)] px-2 py-0.5 text-xs font-medium text-[var(--text-soft)]">Browser-local draft</span>
              </div>
              <p className="mt-1 max-w-3xl text-xs text-[var(--text-soft)]">Plan fixed 96-well layouts locally. This workspace never writes runs, plates, conditions, samples, or assignments to LIMS.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button className="lims-btn lims-btn-secondary" onClick={saveSnapshot}><Download className="h-3.5 w-3.5" aria-hidden="true" />Snapshot</button>
              <button className="lims-btn lims-btn-secondary" onClick={() => input.current?.click()}><Upload className="h-3.5 w-3.5" aria-hidden="true" />Import</button>
              <button className="lims-btn lims-btn-secondary" onClick={() => download(serializeDesignJson(design), `${fileBase(design.runName)}-plate-design.json`, 'application/json')}><Download className="h-3.5 w-3.5" aria-hidden="true" />Export JSON</button>
              <button className="lims-btn lims-btn-ghost" onClick={() => confirm('Discard the active draft? Snapshots are retained.') && replace(createEmptyDesign())}>Discard</button>
            </div>
          </div>
          <input ref={input} className="hidden" type="file" accept=".json,.csv" onChange={event => { const file = event.target.files?.[0]; if (file) void importFile(file); event.currentTarget.value = ''; }} />
          {store.snapshots.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2 text-xs" aria-label="Saved snapshots">
              {store.snapshots.map(snapshot => (
                <span className="rounded border border-[var(--border)] px-2 py-1" key={snapshot.id}>
                  {snapshot.name}
                  <button className="underline ml-1" onClick={() => {
                    if (confirm(`Restore ${snapshot.name}? The snapshot remains available.`)) {
                      replace({ ...clone(snapshot.design), id: crypto.randomUUID(), updatedAt: new Date().toISOString() });
                      setUndo([]);
                      setNotice({ kind: 'success', text: `Restored snapshot ${snapshot.name}.` });
                    }
                  }}>Restore</button>
                  <button className="underline ml-1" onClick={() => {
                    if (confirm(`Delete snapshot ${snapshot.name}?`)) {
                      setStore(current => ({ ...current, snapshots: current.snapshots.filter(s => s.id !== snapshot.id) }));
                      setNotice({ kind: 'success', text: `Deleted snapshot ${snapshot.name}.` });
                    }
                  }}>Delete</button>
                </span>
              ))}
            </div>
          )}
        </header>

        {notice && (
          <ViewerNotice
            title={notice.kind === 'success' ? 'Success' : notice.kind === 'warning' ? 'Warning' : 'Error'}
            text={notice.text}
            tone={notice.kind === 'warning' || notice.kind === 'error' ? 'warn' : 'info'}
          />
        )}

        <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4 overflow-hidden">
          {/* Navigator + Palette (left panel) */}
          <aside className="flex-1 lg:w-80 min-w-0 flex flex-col overflow-hidden">
            <div className="space-y-4 overflow-y-auto pr-1">
              {/* Step indicator */}
              <nav className="flex gap-2 text-xs" aria-label="Design steps" role="navigation">
                {([{ n: 1, label: 'Run' }, { n: 2, label: 'Conditions' }, { n: 3, label: 'Assignment' }, { n: 4, label: 'Review' }] as const).map(s => (
                  <button
                    key={s.n}
                    className={`lims-btn lims-btn-sm ${step === s.n ? 'lims-btn-primary' : step > s.n ? 'lims-btn-secondary' : 'lims-btn-ghost'}`}
                    onClick={() => go(s.n as Step)}
                    disabled={errors.some(e => e.step < s.n)}
                    aria-current={step === s.n ? 'step' : undefined}
                  >
                    {step > s.n && <Check className="h-3 w-3" aria-hidden="true" />}
                    {s.label}
                    {step < s.n && errors.some(e => e.step === s.n) && <AlertTriangle className="h-3 w-3" aria-hidden="true" />}
                  </button>
                ))}
              </nav>

              {/* Navigator */}
              <section aria-labelledby="navigator-heading" className="space-y-2">
                <h3 id="navigator-heading" className="font-semibold lims-label">Plate navigator</h3>
                <input className="lims-input" aria-label="Filter plates" placeholder="Filter plates" value={plateFilter} onChange={e => setPlateFilter(e.target.value)} />
                <div className="max-h-48 space-y-1 overflow-auto" role="listbox" aria-label="Plates">
                  {design.plates
                    .filter(item => item.name.toLowerCase().includes(debouncedPlateFilter.toLowerCase()))
                    .map((item, index) => (
                      <button
                        key={item.id}
                        role="option"
                        aria-selected={item.id === selectedPlate?.id}
                        className={`block w-full rounded-md border p-2 text-left text-sm transition-colors ${item.id === selectedPlate?.id ? 'border-[var(--accent-600)] bg-[var(--accent-50)]' : 'border-[var(--border)] hover:bg-[var(--surface-3)]'}`}
                        onClick={() => setPlateId(item.id)}
                      >
                        <div className="font-medium">{index + 1}. {item.name || 'Unnamed plate'}</div>
                        <span className="block text-xs text-[var(--text-soft)]">{Object.keys(item.wells).length}/96 assigned</span>
                      </button>
                    ))}
                </div>
                <button
                  className="lims-btn lims-btn-secondary w-full"
                  disabled={design.plates.length >= MAX_PLATES}
                  title={`${MAX_PLATES} is a local workspace safety limit`}
                  onClick={() => {
                    const next = addPlate(design, `Plate ${design.plates.length + 1}`);
                    replace(next);
                    setPlateId(next.plates.at(-1)?.id ?? null);
                  }}
                >
                  Add plate ({design.plates.length}/{MAX_PLATES})
                </button>
              </section>

              {/* Palette */}
              <section aria-labelledby="palette-heading" className="space-y-2 pt-2 border-t border-[var(--border)]">
                <h3 id="palette-heading" className="font-semibold lims-label">Condition palette</h3>
                <div className="max-h-[50vh] space-y-2 overflow-y-auto pr-1" role="listbox" aria-label="Conditions">
                  {design.conditions.map((item, index) => (
                    <button
                      key={item.id}
                      role="option"
                      aria-selected={item.id === selectedCondition?.id}
                      className={`block w-full rounded-md border p-2 text-left text-sm transition-colors ${item.id === selectedCondition?.id ? 'border-[var(--accent-600)] bg-[var(--accent-50)]' : 'border-[var(--border)] hover:bg-[var(--surface-3)]'}`}
                      onClick={() => setConditionId(item.id)}
                    >
                      <div className="flex items-center gap-2">
                        <span className="inline-block w-3 h-3 rounded-sm ring-1 ring-inset ring-black/10 dark:ring-white/10" style={{ backgroundColor: conditionColor(item.colorIndex) }} aria-hidden="true" />
                        <b>C{index + 1}</b>
                      </div>
                      <div className="text-xs text-[var(--text-soft)] mt-0.5">{item.experiment}</div>
                      <span className="block text-xs text-[var(--text-soft)]">{[item.strain, item.media, item.transformingDNA].filter(v => v.trim()).join(' · ')}</span>
                    </button>
                  ))}
                  {design.conditions.length === 0 && (
                    <p className="text-xs text-[var(--text-soft)] text-center py-4">No conditions yet. Add conditions in step 2.</p>
                  )}
                </div>
              </section>
            </div>
          </aside>

          {/* Editor / Review (right panel) */}
          <main className="flex-1 min-w-0 flex flex-col overflow-hidden" role="region" aria-label={step === 1 ? 'Run configuration' : step === 2 ? 'Conditions editor' : step === 3 ? 'Plate assignment editor' : 'Review and validation'}>
            {step === 1 && (
              <Run design={design} replace={replace} next={() => go(2)} />
            )}
            {step === 2 && (
              <Conditions
                design={design}
                replace={replace}
                selected={selectedCondition}
                select={setConditionId}
                suggestions={suggestions}
                failed={suggestionFailed}
                retry={loadSuggestions}
                conditionIssues={issues.filter(i => i.step === 2)}
                next={() => go(3)}
              />
            )}
            {step === 3 && selectedPlate && (
              <PlateEditor
                design={design}
                plate={selectedPlate}
                condition={selectedCondition}
                replace={replace}
                undo={undo}
                undoAction={undoAction}
                selectPlate={setPlateId}
                notice={setNotice}
              />
            )}
            {step === 4 && (
              <Review
                design={design}
                issues={issues}
                page={reviewPage}
                setPage={setReviewPage}
                jump={jump}
                exportCsv={exportCsv}
              />
            )}
            {step === 3 && !selectedPlate && (
              <div className="flex-1 flex items-center justify-center text-[var(--text-soft)]">
                <p>Add a plate in step 2 after defining conditions.</p>
              </div>
            )}
          </main>
        </div>
      </section>
    </div>
  );
}

function Run({ design, replace, next }: { design: PlateDesign; replace: (value: PlateDesign) => void; next: () => void }) {
  return (
    <div className="mx-auto mt-6 max-w-xl space-y-4" data-viewer-state="source-empty">
      <div>
        <label className="lims-label" htmlFor="plate-run">Robotic run name</label>
        <input
          id="plate-run"
          autoFocus
          className="lims-input mt-1 w-full"
          value={design.runName}
          onChange={event => replace({ ...design, runName: event.target.value, updatedAt: new Date().toISOString() })}
          aria-describedby="run-hint"
        />
        <p id="run-hint" className="mt-2 text-xs text-[var(--text-soft)]">Local workspace metadata only, not a LIMS run.</p>
      </div>
      {design.runName && (
        <button className="lims-btn lims-btn-primary" onClick={next}>Continue to conditions</button>
      )}
      {!design.runName && (
        <ViewerNotice
          title="Enter a run name"
          text="Provide a robotic run name to continue to the conditions step."
          state="selection-empty"
        />
      )}
    </div>
  );
}

function Conditions({
  design,
  replace,
  selected,
  select,
  suggestions,
  failed,
  retry,
  conditionIssues,
  next
}: {
  design: PlateDesign;
  replace: (value: PlateDesign) => void;
  selected?: PlateCondition;
  select: (id: string | null) => void;
  suggestions: PlateDesignSuggestionsResponse | null;
  failed: boolean;
  retry: () => void;
  conditionIssues: ValidationIssue[];
  next: () => void;
}) {
  const [editing, setEditing] = useState<PlateCondition | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const save = () => {
    if (!editing) return;
    const missing = [
      ['Experiment', editing.experiment],
      ['Strain', editing.strain],
      ['Condition / media', editing.media],
      ['Transforming DNA', editing.transformingDNA]
    ].filter(([, value]) => !value.trim()).map(([label]) => label);
    if (missing.length) {
      setFormError(`Fill in every factor before saving. Missing: ${missing.join(', ')}.`);
      return;
    }
    const duplicateIndex = design.conditions.findIndex(item =>
      item.id !== editing.id &&
      [item.experiment, item.strain, item.media, item.transformingDNA].map(v => v.trim().toLowerCase()).join('|') ===
      [editing.experiment, editing.strain, editing.media, editing.transformingDNA].map(v => v.trim().toLowerCase()).join('|')
    );
    if (duplicateIndex >= 0) {
      setFormError(`A condition with this exact experiment, strain, condition / media, and transforming DNA already exists (C${duplicateIndex + 1}). Change a factor or edit the existing condition.`);
      return;
    }
    const nextDesign = editing.id ? updateCondition(design, editing) : addCondition(design, editing);
    setFormError(null);
    replace(nextDesign);
    select(editing.id || (nextDesign.conditions.at(-1)?.id ?? null));
    setEditing(null);
  };

  const conditionId = selected?.id ?? design.conditions[0]?.id;
  const hasErrors = conditionIssues.length > 0;

  return (
    <div className="flex-1 overflow-y-auto space-y-4" data-viewer-state={design.conditions.length === 0 ? 'source-empty' : undefined}>
      {hasErrors && (
        <ViewerNotice
          title="Condition validation errors"
          text={conditionIssues.map(i => i.message).join(' ')}
          tone="warn"
          state="error"
        />
      )}

      <section className="space-y-4" aria-labelledby="conditions-heading">
        <h3 id="conditions-heading" className="lims-label">Conditions</h3>

        {design.conditions.length > 0 && (
          <ul className="space-y-2" role="list" aria-label="Defined conditions">
            {design.conditions.map((item, index) => (
              <li key={item.id} className="rounded border border-[var(--border)] p-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="inline-block w-3 h-3 rounded-sm ring-1 ring-inset ring-black/10 dark:ring-white/10 shrink-0" style={{ backgroundColor: conditionColor(item.colorIndex) }} aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="font-medium truncate">C{index + 1}: {item.experiment}</div>
                    <div className="text-xs text-[var(--text-soft)] truncate">{[item.strain, item.media, item.transformingDNA].filter(v => v.trim()).join(' · ')}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    className="lims-btn lims-btn-ghost lims-btn-sm"
                    onClick={() => setEditing(item)}
                    aria-label={`Edit condition C${index + 1}`}
                  >
                    <span className="sr-only">Edit condition C{index + 1}</span>
                    ✎
                  </button>
                  <button
                    className="lims-btn lims-btn-ghost lims-btn-sm text-[var(--data-mut)]"
                    onClick={() => {
                      if (confirm(`Delete condition C${index + 1}? Wells assigned to it will be cleared.`)) {
                        const next = deleteCondition(design, item.id);
                        replace(next);
                        select(next.conditions[0]?.id ?? null);
                      }
                    }}
                    aria-label={`Delete condition C${index + 1}`}
                  >
                    <span className="sr-only">Delete condition C{index + 1}</span>
                    ✕
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="rounded border border-[var(--border)] bg-[var(--surface)] p-4">
          <h4 className="font-semibold mb-3">{editing ? 'Edit condition' : 'Add condition'}</h4>
          {formError && (
            <ViewerNotice title="Form error" text={formError} tone="warn" state="error" />
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <FactorSelect
              label="Experiment"
              value={editing?.experiment ?? ''}
              options={suggestions?.factors.experiment ?? []}
              onChange={v => setEditing(c => c ? { ...c, experiment: v } : { id: '', experiment: v, strain: '', media: '', transformingDNA: '', colorIndex: 0 })}
              disabled={failed}
            />
            <FactorSelect
              label="Strain"
              value={editing?.strain ?? ''}
              options={suggestions?.factors.strain ?? []}
              onChange={v => setEditing(c => c ? { ...c, strain: v } : { id: '', experiment: '', strain: v, media: '', transformingDNA: '', colorIndex: 0 })}
              disabled={failed}
            />
            <FactorSelect
              label="Condition / media"
              value={editing?.media ?? ''}
              options={suggestions?.factors.media ?? []}
              onChange={v => setEditing(c => c ? { ...c, media: v } : { id: '', experiment: '', strain: '', media: v, transformingDNA: '', colorIndex: 0 })}
              disabled={failed}
            />
            <FactorSelect
              label="Transforming DNA"
              value={editing?.transformingDNA ?? ''}
              options={suggestions?.factors.transformingDNA ?? []}
              onChange={v => setEditing(c => c ? { ...c, transformingDNA: v } : { id: '', experiment: '', strain: '', media: '', transformingDNA: v, colorIndex: 0 })}
              disabled={failed}
            />
          </div>
          {failed && (
            <ViewerNotice
              title="Suggestions unavailable"
              text="Custom values remain valid. The suggestion service could not be reached."
              tone="warn"
              state="partial"
              onRetry={retry}
              actionLabel="Retry suggestions"
            />
          )}
          <div className="mt-4 flex gap-2">
            <button className="lims-btn lims-btn-primary" onClick={save} disabled={!editing || formError ? false : !editing.experiment.trim() || !editing.strain.trim() || !editing.media.trim() || !editing.transformingDNA.trim()}>
              {editing ? 'Save changes' : 'Add condition'}
            </button>
            {editing && <button className="lims-btn lims-btn-ghost" onClick={() => setEditing(null)}>Cancel</button>}
          </div>
        </div>

        {design.conditions.length > 0 && (
          <button className="lims-btn lims-btn-primary w-full" onClick={next}>
            Continue to assignment
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </section>
    </div>
  );
}

function FactorSelect({ label, value, options, onChange, disabled }: { label: string; value: string; options: string[]; onChange: (next: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [browseAll, setBrowseAll] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const inputValue = useRef(value);
  const listId = useId();
  const inputId = `${listId}-input`;
  const filtered = filterFactorOptions(options, browseAll ? '' : value);
  const optionId = (index: number) => `${listId}-option-${index}`;

  const choose = (next: string) => {
    inputValue.current = next;
    onChange(next);
    setOpen(false);
    setBrowseAll(false);
    setActive(-1);
  };

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) {
        setOpen(false);
        setBrowseAll(false);
        setActive(-1);
      }
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, []);

  useEffect(() => {
    if (value !== inputValue.current) {
      inputValue.current = value;
      setOpen(false);
      setBrowseAll(false);
      setActive(-1);
    }
  }, [value]);

  useEffect(() => {
    if (open && active >= 0) document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }, [active, open, filtered.length]);

  const keyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) setBrowseAll(false);
      setOpen(true);
      setActive(index => filtered.length ? Math.min(filtered.length - 1, Math.max(0, index + 1)) : -1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) setBrowseAll(false);
      setOpen(true);
      setActive(index => filtered.length ? index <= 0 ? filtered.length - 1 : index - 1 : -1);
    } else if (event.key === 'Enter' && open && active >= 0) {
      event.preventDefault();
      choose(filtered[active]);
    } else if (event.key === 'Escape') {
      setOpen(false);
      setBrowseAll(false);
      setActive(-1);
    } else if (event.key === 'Tab') {
      setOpen(false);
      setBrowseAll(false);
      setActive(-1);
    }
  };

  return (
    <div className="relative" ref={wrapper}>
      <label className="lims-label" htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        type="text"
        className="lims-input mt-1"
        value={value}
        onChange={event => { inputValue.current = event.target.value; onChange(event.target.value); }}
        onKeyDown={keyDown}
        onFocus={() => { setBrowseAll(false); setOpen(true); setActive(-1); }}
        onBlur={() => setTimeout(() => { setOpen(false); setBrowseAll(false); setActive(-1); }, 150)}
        aria-autocomplete="list"
        aria-controls={listId}
        aria-expanded={open}
        disabled={disabled}
        placeholder={disabled ? 'Suggestions unavailable' : 'Type to filter or browse all'}
      />
      {open && (
        <ul id={listId} role="listbox" aria-label={label} className="lims-popover mt-1 w-full max-h-48 overflow-auto z-10" style={{ minWidth: '100%' }}>
          {filtered.length === 0 && !browseAll && options.length > 0 && (
            <li className="px-3 py-2 text-xs text-[var(--text-soft)]">
              No matches. <button className="underline" onClick={() => setBrowseAll(true)}>Browse all {options.length}</button>
            </li>
          )}
          {filtered.map((opt, idx) => (
            <li
              key={opt}
              id={optionId(idx)}
              role="option"
              aria-selected={active === idx}
              className={`px-3 py-2 cursor-pointer ${active === idx ? 'bg-[var(--accent-50)] text-[var(--accent-700)]' : ''}`}
              onClick={() => choose(opt)}
              onMouseEnter={() => setActive(idx)}
            >
              {opt}
            </li>
          ))}
          {filtered.length === 0 && browseAll && (
            <li className="px-3 py-2 text-xs text-[var(--text-soft)]">No suggestions available.</li>
          )}
        </ul>
      )}
    </div>
  );
}

function Assignment({
  design,
  plate,
  condition,
  filter,
  setFilter,
  selectPlate,
  selectCondition,
  replace,
  undo,
  undoAction,
  notice
}: {
  design: PlateDesign;
  plate?: PlateDesign['plates'][number];
  condition?: PlateCondition;
  filter: string;
  setFilter: (value: string) => void;
  selectPlate: (id: string | null) => void;
  selectCondition: (id: string | null) => void;
  replace: (value: PlateDesign, remember?: boolean) => void;
  undo: PlateDesign[];
  undoAction: () => void;
  notice: (value: Notice) => void;
}) {
  // Debounced (C8): filter the plate list per pause, not per keystroke.
  const debouncedFilter = useDebouncedValue(filter, 250);
  const filtered = design.plates.filter(item => item.name.toLowerCase().includes(debouncedFilter.toLowerCase()));
  return (
    <div className="mt-4 grid gap-4 xl:grid-cols-[250px_minmax(0,1fr)]">
      <aside className="space-y-2">
        <h3 className="font-semibold lims-label">Plate navigator</h3>
        <input className="lims-input" aria-label="Filter plates" placeholder="Filter plates" value={filter} onChange={e => setFilter(e.target.value)} />
        <div className="max-h-64 space-y-1 overflow-auto" role="listbox" aria-label="Plates">
          {filtered.map((item, index) => (
            <button
              key={item.id}
              role="option"
              aria-selected={item.id === plate?.id}
              className={`block w-full rounded-md border p-2 text-left text-sm transition-colors ${item.id === plate?.id ? 'border-[var(--accent-600)] bg-[var(--accent-50)]' : 'border-[var(--border)] hover:bg-[var(--surface-3)]'}`}
              onClick={() => selectPlate(item.id)}
            >
              {index + 1}. {item.name || 'Unnamed plate'}
              <span className="block text-xs text-[var(--text-soft)]">{Object.keys(item.wells).length}/96 assigned</span>
            </button>
          ))}
        </div>
        <button
          className="lims-btn lims-btn-secondary w-full"
          disabled={design.plates.length >= MAX_PLATES}
          title={`${MAX_PLATES} is a local workspace safety limit`}
          onClick={() => {
            const next = addPlate(design, `Plate ${design.plates.length + 1}`);
            replace(next);
            selectPlate(next.plates.at(-1)?.id ?? null);
          }}
        >
          Add plate ({design.plates.length}/{MAX_PLATES})
        </button>
        <h3 className="pt-2 font-semibold lims-label">Condition palette</h3>
        <div className="max-h-[55vh] space-y-2 overflow-y-auto pr-1" role="listbox" aria-label="Conditions">
          {design.conditions.map((item, index) => (
            <button
              key={item.id}
              role="option"
              aria-selected={item.id === condition?.id}
              className={`block w-full rounded-md border p-2 text-left text-sm transition-colors ${item.id === condition?.id ? 'border-[var(--accent-600)] bg-[var(--accent-50)]' : 'border-[var(--border)] hover:bg-[var(--surface-3)]'}`}
              onClick={() => selectCondition(item.id)}
            >
              <div className="flex items-center gap-2">
                <span className="inline-block w-3 h-3 rounded-sm ring-1 ring-inset ring-black/10 dark:ring-white/10 shrink-0" style={{ backgroundColor: conditionColor(item.colorIndex) }} aria-hidden="true" />
                <b>C{index + 1}</b>
              </div>
              <span className="block text-xs text-[var(--text-soft)]">{item.experiment}</span>
              <span className="block text-xs text-[var(--text-soft)]">{[item.strain, item.media, item.transformingDNA].filter(v => v.trim()).join(' · ')}</span>
            </button>
          ))}
        </div>
      </aside>
      <main className="min-w-0">
        {plate ? (
          <PlateEditor design={design} plate={plate} condition={condition} replace={replace} undo={undo} undoAction={undoAction} selectPlate={selectPlate} notice={notice} />
        ) : (
          <p className="text-[var(--text-soft)] text-center py-8">Add a plate after defining conditions.</p>
        )}
      </main>
    </div>
  );
}

function PlateEditor({
  design,
  plate,
  condition,
  replace,
  undo,
  undoAction,
  selectPlate,
  notice
}: {
  design: PlateDesign;
  plate: PlateDesign['plates'][number];
  condition?: PlateCondition;
  replace: (value: PlateDesign, remember?: boolean) => void;
  undo: PlateDesign[];
  undoAction: () => void;
  selectPlate: (id: string | null) => void;
  notice: (value: Notice) => void;
}) {
  const reps = replicateNumbers(design);
  const wells = allWellIds();
  const apply = (next: PlateDesign) => replace(next, true);
  // ADDITIVE (C7): per-well hover tooltip + click detail popover + plate-map
  // image export. Assignment, keyboard grid nav, and role=gridcell are
  // unchanged; the popover opens only for pointer clicks (event.detail > 0) so
  // keyboard Enter/Space never steals focus out of the grid.
  const [detailWell, setDetailWell] = useState<WellId | null>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const detailAssignment = detailWell ? plate.wells[detailWell] : undefined;
  const detailConditionIndex = detailAssignment ? design.conditions.findIndex(item => item.id === detailAssignment.conditionId) : -1;
  const detailCondition = detailConditionIndex >= 0 ? design.conditions[detailConditionIndex] : undefined;
  const detailRep = detailWell ? reps.get(`${plate.id}:${detailWell}`) : undefined;

  const needCondition = () => {
    if (!condition) {
      notice({ kind: 'warning', text: 'Choose a condition before assigning wells.' });
      return false;
    }
    return true;
  };

  const bulk = (ids: WellId[], unassigned = false) => {
    if (needCondition()) apply(fillPlateWells(design, plate.id, condition!.id, ids, unassigned));
  };

  const onKey = (event: React.KeyboardEvent<HTMLButtonElement>, well: WellId) => {
    const at = wells.indexOf(well);
    const next = event.key === 'Home' ? Math.floor(at / 12) * 12 :
      event.key === 'End' ? Math.floor(at / 12) * 12 + 11 :
      event.key === 'ArrowLeft' ? at - 1 :
      event.key === 'ArrowRight' ? at + 1 :
      event.key === 'ArrowUp' ? at - 12 :
      event.key === 'ArrowDown' ? at + 12 : -1;
    if (next >= 0 && next < wells.length) {
      event.preventDefault();
      document.getElementById(`plate-well-${plate.id}-${wells[next]}`)?.focus();
    }
  };

  return (
    <div className="relative flex-1 flex flex-col min-h-0" data-viewer-state="source-empty">
      <div className="flex flex-wrap gap-2 items-center">
        <input
          aria-label="Plate name"
          className="lims-input !w-48"
          value={plate.name}
          onChange={event => replace(updatePlate(design, { ...plate, name: event.target.value }))}
        />
        <button className="lims-btn lims-btn-ghost" onClick={() => confirm(`Clear ${Object.keys(plate.wells).length} assigned wells on ${plate.name || 'this plate'}?`) && apply(clearPlate(design, plate.id))}>
          Clear plate
        </button>
        <button className="lims-btn lims-btn-ghost" onClick={() => {
          if (confirm('Duplicate this layout into a new plate?')) {
            const next = duplicatePlateLayout(design, plate.id, `${plate.name || 'Plate'} copy`);
            apply(next);
            selectPlate(next.plates.at(-1)?.id ?? null);
          }
        }}>
          Duplicate layout
        </button>
        <button className="lims-btn lims-btn-ghost" onClick={() => {
          if (confirm(`Delete ${plate.name || 'this plate'} and its ${Object.keys(plate.wells).length} assignments?`)) {
            const at = design.plates.indexOf(plate);
            const next = deletePlate(design, plate.id);
            apply(next);
            selectPlate(next.plates[Math.max(0, at - 1)]?.id ?? null);
          }
        }}>
          Delete plate
        </button>
        {undo.length > 0 && (
          <button className="lims-btn lims-btn-secondary" onClick={undoAction}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />Undo
          </button>
        )}
        <ExportFigureMenu
          getTarget={() => mapRef.current}
          title={`Plate map — ${plate.name || 'Unnamed plate'}`}
          filenameBase={`plate-map-${fileBase(plate.name || 'plate')}`}
          label="Export map"
          compact
          onBeforeExport={() => setDetailWell(null)}
        />
      </div>

      <div className="mt-3 flex flex-wrap gap-2 text-xs">
        <button className="lims-btn lims-btn-ghost lims-btn-sm" onClick={() => bulk(wells, true)}>Fill unassigned</button>
        {['A','B','C','D','E','F','G','H'].map(row => (
          <button key={row} className="lims-btn lims-btn-ghost lims-btn-sm" onClick={() => bulk(wells.filter(well => well.startsWith(row)))}>Fill row {row}</button>
        ))}
        {Array.from({ length: 12 }, (_, index) => (
          <button key={index} className="lims-btn lims-btn-ghost lims-btn-sm" onClick={() => bulk(wells.filter(well => well.endsWith(String(index + 1))))}>Fill column {index + 1}</button>
        ))}
      </div>

      <p className="mt-3 text-xs text-[var(--text-soft)]">The 96-well map scrolls within this region on narrow screens. Arrow keys move focus; Home and End move within a row; Enter and Space assign the active condition.</p>

      <div className="mt-2 flex-1 min-h-0 overflow-auto" aria-label={`${plate.name || 'Active'} plate map`} role="region" tabIndex={0}>
        <div ref={mapRef} className="grid min-w-[610px] grid-cols-[30px_repeat(12,44px)] gap-1">
          <span />
          {Array.from({ length: 12 }, (_, index) => (
            <b key={index} className="flex items-center justify-center pt-2 text-[11px] font-semibold text-[var(--text-faint)]">{index + 1}</b>
          ))}
          {['A','B','C','D','E','F','G','H'].map((row, rowIndex) => (
            <React.Fragment key={row}>
              <b className="flex items-center justify-center text-[11px] font-semibold text-[var(--text-faint)]">{row}</b>
              {wells.slice(rowIndex * 12, rowIndex * 12 + 12).map(well => {
                const assignment = plate.wells[well];
                const index = assignment ? design.conditions.findIndex(item => item.id === assignment.conditionId) : -1;
                const label = assignment ? `${well}, condition C${index + 1}, replicate ${reps.get(`${plate.id}:${well}`)}` : `${well}, unassigned`;
                const cond = index >= 0 ? design.conditions[index] : undefined;
                const tip = assignment && cond
                  ? `Well ${well} — ${plate.name || 'Unnamed plate'}\nC${index + 1} ${cond.experiment}\n${[cond.strain, cond.media, cond.transformingDNA].filter(v => v.trim()).join(' · ')}\nReplicate R${reps.get(`${plate.id}:${well}`)} · assignment #${assignment.assignmentOrder}`
                  : `Well ${well} — ${plate.name || 'Unnamed plate'}\nUnassigned — click with a condition selected to assign`;
                return (
                  <Tooltip key={well} className="h-11 w-full" content={tip}>
                    <button
                      role="gridcell"
                      aria-label={label}
                      id={`plate-well-${plate.id}-${well}`}
                      className="h-full w-full rounded-md border text-[11px] leading-tight font-semibold transition-all hover:ring-2 hover:ring-[var(--accent-400)] focus-visible:outline-2 focus-visible:outline-[var(--accent-500)]"
                      style={assignment ? { backgroundColor: conditionColor(design.conditions[index]?.colorIndex ?? 0), color: 'white', borderColor: 'transparent' } : { borderColor: 'var(--border)' }}
                      onClick={event => { if (event.detail > 0) setDetailWell(well); needCondition() && apply(assignWell(design, plate.id, well, condition!.id)); }}
                      onKeyDown={event => onKey(event, well)}
                      tabIndex={0}
                    >
                      {assignment ? (
                        <>
                          C{index + 1}<br />
                          <span className="text-[10px] opacity-90">R{reps.get(`${plate.id}:${well}`)}</span>
                        </>
                      ) : (
                        <span className="font-medium text-[var(--text-faint)]">{well}</span>
                      )}
                    </button>
                  </Tooltip>
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </div>
      <DetailPopover
        open={detailWell !== null}
        onClose={() => setDetailWell(null)}
        title={`Well ${detailWell ?? ''} — ${plate.name || 'Unnamed plate'}`}
      >
        {detailAssignment && detailCondition ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="inline-block h-3 w-3 rounded-sm ring-1 ring-inset ring-black/10 dark:ring-white/10" style={{ backgroundColor: conditionColor(detailCondition.colorIndex) }} aria-hidden="true" />
              <span className="font-medium text-[var(--text)]">C{detailConditionIndex + 1} · {detailCondition.experiment}</span>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-[var(--text-faint)]">Strain</dt><dd className="text-[var(--text)]">{detailCondition.strain}</dd>
              <dt className="text-[var(--text-faint)]">Media</dt><dd className="text-[var(--text)]">{detailCondition.media}</dd>
              <dt className="text-[var(--text-faint)]">Transforming DNA</dt><dd className="text-[var(--text)]">{detailCondition.transformingDNA}</dd>
              <dt className="text-[var(--text-faint)]">Replicate</dt><dd className="tabular-nums text-[var(--text)]">R{detailRep}</dd>
              <dt className="text-[var(--text-faint)]">Assignment order</dt><dd className="tabular-nums text-[var(--text)]">#{detailAssignment.assignmentOrder}</dd>
            </dl>
          </div>
        ) : (
          <p>Well {detailWell} is unassigned. Pick a condition in the palette, then click this well to assign it.</p>
        )}
      </DetailPopover>
    </div>
  );
}

function Review({
  design,
  issues,
  page,
  setPage,
  jump,
  exportCsv
}: {
  design: PlateDesign;
  issues: ReturnType<typeof validateDesign>;
  page: number;
  setPage: (value: number) => void;
  jump: (issue: ReturnType<typeof validateDesign>[number]) => void;
  exportCsv: () => void;
}) {
  const pages = Math.max(1, Math.ceil(design.plates.length / 6));
  const plates = design.plates.slice(page * 6, page * 6 + 6);
  const totals = occupancySummary(design);
  const hasErrors = issues.some(i => i.severity === 'error');

  return (
    <div className="flex-1 overflow-y-auto space-y-4" data-viewer-state={hasErrors ? 'error' : issues.length > 0 ? 'partial' : 'source-empty'}>
      <div className="rounded border border-[var(--border)] p-3 bg-[var(--surface)]">
        <b>{design.runName || 'Untitled run'}</b>: {design.plates.length} plates, {design.conditions.length} conditions, {totals.assigned}/{totals.total} assigned wells.
      </div>

      <section aria-labelledby="review-plates-heading" className="space-y-3">
        <h3 id="review-plates-heading" className="font-semibold lims-label">Plates overview</h3>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {plates.map(plate => (
            <div key={plate.id} className="rounded border border-[var(--border)] p-3">
              <b>{plate.name || 'Unnamed plate'}</b>
              <div className="mt-2 grid grid-cols-12 gap-0.5" role="img" aria-label={`${plate.name || 'Unnamed plate'}: ${Object.keys(plate.wells).length}/96 wells assigned`}>
                {allWellIds().map(well => {
                  const assignment = plate.wells[well];
                  const index = assignment ? design.conditions.findIndex(item => item.id === assignment.conditionId) : -1;
                  return (
                    <span
                      key={well}
                      className="h-3 rounded-sm"
                      style={assignment ? { backgroundColor: conditionColor(design.conditions[index]?.colorIndex ?? 0) } : { backgroundColor: 'var(--border)' }}
                    />
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-[var(--text-soft)]">{Object.keys(plate.wells).length}/96 assigned</p>
            </div>
          ))}
        </div>
        {pages > 1 && (
          <div className="flex items-center gap-2 justify-center">
            <button className="lims-btn lims-btn-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /> Previous
            </button>
            <span className="p-2 text-sm">Page {page + 1} of {pages}</span>
            <button className="lims-btn lims-btn-secondary" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
              Next <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </section>

      <section aria-labelledby="checks-heading" className="space-y-2">
        <h3 id="checks-heading" className="font-semibold lims-label">Checks</h3>
        {issues.length > 0 ? (
          <ul className="space-y-1 text-sm" role="list">
            {issues.map((issue, index) => (
              <li key={`${issue.code}-${index}`} className={`flex items-start gap-2 ${issue.severity === 'error' ? 'text-[var(--data-mut)]' : 'text-amber-700'}`}>
                <span className="shrink-0 font-medium">
                  {issue.severity === 'error' ? <AlertTriangle className="h-4 w-4" aria-hidden="true" /> : <AlertTriangle className="h-4 w-4" aria-hidden="true" />}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="font-medium capitalize">{issue.severity}: {issue.message}</div>
                  <div className="text-xs text-[var(--text-soft)]">Step {issue.step}{issue.plateId ? ` • Plate ${issue.plateId.slice(0, 8)}` : ''}{issue.conditionId ? ` • Condition ${issue.conditionId.slice(0, 8)}` : ''}{issue.wellId ? ` • Well ${issue.wellId}` : ''}</div>
                </div>
                <button className="lims-btn lims-btn-ghost lims-btn-sm shrink-0" onClick={() => jump(issue)}>Go to</button>
              </li>
            ))}
          </ul>
        ) : (
          <ViewerNotice title="All checks passed" text="No errors or warnings found in the current design." state="source-empty" />
        )}
      </section>

      <div className="pt-4 border-t border-[var(--border)] flex flex-wrap gap-2 items-center">
        <button className="lims-btn lims-btn-primary" onClick={exportCsv}>
          <Download className="h-3.5 w-3.5" aria-hidden="true" />Download pipeline CSV
        </button>
        <p className="text-xs text-[var(--text-soft)] ml-auto">This download is a layout hand-off only. It does not create LIMS records.</p>
      </div>
    </div>
  );
}