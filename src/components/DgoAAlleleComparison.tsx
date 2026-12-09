'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, Info, X } from 'lucide-react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { fetchDataMode } from '@/lib/dataMode';
import Notice, { ViewerLoading } from './ViewerNotice';
import ExportFigureMenu from './ExportFigureMenu';
import ChartTooltip from './viewers/ChartTooltip';
import DetailPopover from './viewers/DetailPopover';
import ProgressBar from './viewers/ProgressBar';
import { useSlowLoad } from './viewers/useSlowLoad';
import {
  OTHER_GROUP_ID,
  dgoaAlignment,
  dgoaComposition,
  dgoaRulerMarks,
  type DgoAAlignmentView,
  type DgoACompositionGroup,
  type DgoACompositionSample,
  type DgoAGroupMode,
  type DgoAMeasurement,
  type DgoAVariant,
} from '@/lib/dgoaAlleles';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

interface DgoADataset {
  variants?: DgoAVariant[];
  measurements?: DgoAMeasurement[];
  warnings?: string[];
  source?: { available?: boolean; identity?: string };
  error?: string;
}

type Metric = 'relative' | 'total';

/** Minimal sample metadata the composition view needs for grouped headers. */
export interface DgoASampleMeta {
  id: string;
  name?: string;
  experiment?: string;
  condition?: string;
  strain?: string;
  donor_dna?: string;
  replicate?: string;
  transfer?: number;
}

type SortKey = 'experiment' | 'condition' | 'strain' | 'dna' | 'replicate' | 'transfer' | 'seqorder';
const SORT_LEVELS: readonly { key: SortKey; label: string }[] = [
  { key: 'experiment', label: 'Experiment' },
  { key: 'condition', label: 'Condition' },
  { key: 'strain', label: 'Strain' },
  { key: 'dna', label: 'DNA' },
  { key: 'replicate', label: 'Replicate' },
  { key: 'transfer', label: 'Transfer' },
  { key: 'seqorder', label: 'Seqorder' },
];
const SORT_LEVEL_BY_KEY = new Map(SORT_LEVELS.map(level => [level.key, level]));
const DEFAULT_SORT: SortKey[] = ['experiment', 'condition', 'strain', 'dna', 'replicate', 'transfer'];

interface DgoAAlleleComparisonProps {
  selected: Set<string>;
  samples?: DgoASampleMeta[];
  onPickSamples?: () => void;
  experiment?: string;
}

const COL_W = 42;
const BAR_W = 26;
const BAND_H = 18;
const PAD_L = 54;
const PAD_R = 18;
const PAD_T = 14;
const PAD_B = 96;
const PLOT_H = 258;
const OTHER_COLOR = '#94a3b8';
/** First assayed residue / nucleotide in the amplicon (gh issue #23). */
const SEQUENCE_START: Record<DgoAAlignmentView, number> = { aa: 2, dna: 4 };
const ALIGNMENT_LABEL_PX = 160;
const ALIGNMENT_GAP_PX = 8;
const MONO_CHAR_PX = 7.2;

const countFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

function colorForLabel(label: string): string {
  let hash = 0;
  for (let index = 0; index < label.length; index += 1) {
    hash = (hash * 31 + label.charCodeAt(index)) | 0;
  }
  return `hsl(${Math.abs(hash) % 360} 46% 52%)`;
}

function groupColor(id: string): string {
  return id === OTHER_GROUP_ID ? OTHER_COLOR : colorForLabel(id);
}

function percent(relative: number): string {
  return `${(relative * 100).toFixed(1)}%`;
}

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function clipLabel(label: string, max = 22): string {
  return label.length > max ? `${label.slice(0, max - 1)}\u2026` : label;
}

function sampleSortValue(sample: DgoACompositionSample, meta: DgoASampleMeta | undefined, key: SortKey): string | number | null {
  if (key === 'seqorder') return sample.seqorder || null;
  if (!meta) return null;
  if (key === 'experiment') return meta.experiment || null;
  if (key === 'condition') return meta.condition || null;
  if (key === 'strain') return meta.strain || null;
  if (key === 'dna') return meta.donor_dna || null;
  if (key === 'replicate') return meta.replicate || null;
  return typeof meta.transfer === 'number' ? meta.transfer : null;
}

function sampleSortLabel(sample: DgoACompositionSample, meta: DgoASampleMeta | undefined, key: SortKey): string {
  const value = sampleSortValue(sample, meta, key);
  if (value == null || value === '') return 'none';
  if (key === 'transfer') return `T${value}`;
  if (key === 'replicate') return `Rep ${value}`;
  return String(value);
}

function compareDgoaSamples(a: DgoACompositionSample, b: DgoACompositionSample, order: SortKey[], metaById: Map<string, DgoASampleMeta>): number {
  for (const key of order) {
    const av = sampleSortValue(a, metaById.get(a.sampleId), key);
    const bv = sampleSortValue(b, metaById.get(b.sampleId), key);
    if (av == null && bv == null) continue;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === 'number' && typeof bv === 'number') {
      if (av !== bv) return av - bv;
    } else {
      const cmp = String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' });
      if (cmp !== 0) return cmp;
    }
  }
  return a.sampleId.localeCompare(b.sampleId, undefined, { numeric: true, sensitivity: 'base' })
    || a.seqorder.localeCompare(b.seqorder, undefined, { numeric: true, sensitivity: 'base' });
}

interface DgoaColumnBandCell {
  key: string;
  label: string;
  start: number;
  span: number;
}

interface DgoaColumnBand {
  levelKey: SortKey;
  levelLabel: string;
  cells: DgoaColumnBandCell[];
}

function buildDgoaColumnBands(samples: readonly DgoACompositionSample[], order: SortKey[], metaById: Map<string, DgoASampleMeta>): DgoaColumnBand[] {
  return order.map((levelKey, levelIdx) => {
    const cells: DgoaColumnBandCell[] = [];
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index];
      const meta = metaById.get(sample.sampleId);
      const composite = order.slice(0, levelIdx + 1)
        .map(key => String(sampleSortValue(sample, meta, key) ?? ''))
        .join('||');
      const label = sampleSortLabel(sample, meta, levelKey);
      const previous = cells[cells.length - 1];
      if (previous?.key === composite) {
        previous.span += 1;
      } else {
        cells.push({ key: composite, label, start: index, span: 1 });
      }
    }
    return { levelKey, levelLabel: SORT_LEVEL_BY_KEY.get(levelKey)?.label ?? levelKey, cells };
  });
}

export default function DgoAAlleleComparison({ selected, samples = [], onPickSamples, experiment = '' }: DgoAAlleleComparisonProps) {
  const [data, setData] = useState<DgoADataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<DgoAGroupMode>('aa');
  const [topN, setTopN] = useState(50);
  const [metric, setMetric] = useState<Metric>('relative');
  const [isolated, setIsolated] = useState<Set<string>>(new Set());
  const [view, setView] = useState<DgoAAlignmentView>('aa');
  const [frame, setFrame] = useState(0);
  const [panelOpen, setPanelOpen] = useState(true);
  const [sortOrder, setSortOrder] = useState<SortKey[]>(DEFAULT_SORT);
  const [alignmentChars, setAlignmentChars] = useState(0);
  const [hovered, setHovered] = useState<string | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  // The allele group whose details button was clicked; drives the popover.
  const [detailGroup, setDetailGroup] = useState<DgoACompositionGroup | null>(null);
  const figureRef = useRef<HTMLDivElement | null>(null);
  const alignmentViewportRef = useRef<HTMLDivElement | null>(null);
  // Loads longer than 3 s swap the skeleton for a progress bar.
  const slowLoad = useSlowLoad(loading);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(null); setData(null);
    fetchDataMode(experiment ? `/api/dgoa-alleles?experiment=${encodeURIComponent(experiment)}` : '/api/dgoa-alleles')
      .then(async response => {
        const json = (await response.json()) as DgoADataset;
        if (!response.ok || json.error) throw new Error(json.error || `HTTP ${response.status}`);
        if (alive) setData(json);
      })
      .catch(cause => {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [retry, experiment]);

  useEffect(() => {
    setView(mode);
  }, [mode]);

  useEffect(() => {
    setFrame(0);
  }, [view, isolated]);

  const variants = data?.variants ?? [];
  const measurements = data?.measurements ?? [];
  const coverageWarning = data?.source?.available === false;
  const warnings = data?.warnings ?? [];

  const filtered = useMemo(
    () => measurements.filter(measurement => selected.has(measurement.sampleId)),
    [measurements, selected],
  );

  const measuredSampleIds = useMemo(
    () => new Set(measurements.map(measurement => measurement.sampleId)),
    [measurements],
  );

  const missingSamples = useMemo(() => {
    let count = 0;
    for (const sampleId of selected) if (!measuredSampleIds.has(sampleId)) count += 1;
    return count;
  }, [selected, measuredSampleIds]);

  const composition = useMemo(
    () => dgoaComposition(variants, filtered, mode, topN),
    [variants, filtered, mode, topN],
  );

  const selectedAlignmentSamples = useMemo(
    () => new Set(filtered.map(measurement => measurement.sampleId)),
    [filtered],
  );

  const alignment = useMemo(
    () => dgoaAlignment(variants, measurements, mode, isolated, selectedAlignmentSamples, view),
    [variants, measurements, mode, isolated, selectedAlignmentSamples, view],
  );

  // gh issue #22: dgoA columns get the same metadata-driven sort and grouped
  // headers as the verAB library-variant chart. The sample rows already carry
  // experiment/condition/strain/donor/replicate/transfer; index them by both
  // the sequencing-sample id and its display name.
  const sampleMetaById = useMemo(() => {
    const map = new Map<string, DgoASampleMeta>();
    for (const sample of samples) {
      map.set(sample.id, sample);
      if (sample.name) map.set(sample.name, sample);
    }
    return map;
  }, [samples]);

  const displaySamples = useMemo(
    () => [...composition.samples].sort((a, b) => compareDgoaSamples(a, b, sortOrder, sampleMetaById)),
    [composition.samples, sortOrder, sampleMetaById],
  );

  const columnBands = useMemo(
    () => buildDgoaColumnBands(displaySamples, sortOrder, sampleMetaById),
    [displaySamples, sortOrder, sampleMetaById],
  );
  const groupedBands = useMemo(
    () => columnBands.filter(band => band.cells.some(cell => cell.label !== 'none')),
    [columnBands],
  );

  const moveSortLevel = (key: SortKey, delta: -1 | 1) => {
    setSortOrder(previous => {
      const index = previous.indexOf(key);
      const nextIndex = index + delta;
      if (index < 0 || nextIndex < 0 || nextIndex >= previous.length) return previous;
      const next = [...previous];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    });
  };
  const disableSortLevel = (key: SortKey) => {
    setSortOrder(previous => previous.length <= 1 ? previous : previous.filter(candidate => candidate !== key));
  };
  const enableSortLevel = (key: SortKey) => {
    setSortOrder(previous => previous.includes(key) ? previous : [...previous, key]);
  };

  // gh issue #23.1: size the alignment window to the panel instead of a fixed
  // 20 aa / 60 nt. The label column and gap are reserved; the rest is sequence.
  useEffect(() => {
    const element = alignmentViewportRef.current;
    if (!element || !panelOpen || alignment.rows.length === 0) return;
    const measure = () => {
      const usable = element.clientWidth - ALIGNMENT_LABEL_PX - ALIGNMENT_GAP_PX - 8;
      setAlignmentChars(Math.max(20, Math.floor(usable / MONO_CHAR_PX)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [panelOpen, alignment.rows.length, view]);

  const toggleIsolated = (id: string) => {
    setIsolated(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Additive CSV export of the plotted composition (per sample/allele segment).
  const exportCsv = () => {
    const labelById = new Map(composition.groups.map(group => [group.id, group.label]));
    const rows = ['sample_id,seqorder,allele,count,relative'];
    // Match the chart's current sort/group order, not the raw aggregation order
    // (gh issue #24: export the data as shown).
    for (const sample of displaySamples) {
      for (const segment of sample.segments) {
        rows.push([csvEscape(sample.sampleId), csvEscape(sample.seqorder), csvEscape(labelById.get(segment.groupId) ?? segment.groupId), String(segment.count), segment.relative.toFixed(6)].join(','));
      }
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dgoa-allele-composition-${mode}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleSegmentEnter = (event: React.MouseEvent<SVGRectElement>, text: string) => {
    const box = figureRef.current?.getBoundingClientRect();
    if (!box) return;
    setTip({ x: event.clientX - box.left, y: event.clientY - box.top, text });
  };

  // Wider default: use the measured panel width (gh issue #23.1), with a
  // sensible fallback for the first paint before ResizeObserver runs.
  const windowWidth = Math.max(20, alignmentChars || (view === 'aa' ? 60 : 180));
  const visibleWindow = Math.min(windowWidth, alignment.length);
  const maxFrame = Math.max(0, alignment.length - visibleWindow);
  const safeFrame = Math.min(frame, maxFrame);
  const positionOffset = SEQUENCE_START[view];
  const visibleRows = alignment.rows.map(row => ({
    ...row,
    visible: row.sequence.slice(safeFrame, safeFrame + visibleWindow),
  }));
  const mismatched = new Set<number>();
  for (let offset = 0; offset < visibleWindow; offset += 1) {
    const column = safeFrame + offset;
    const first = visibleRows[0]?.sequence[column];
    if (visibleRows.some(row => row.sequence[column] !== first)) mismatched.add(column);
  }
  // gh issue #23.2/#23.3: the amplicon starts at native residue 2 / nucleotide
  // 4, so tick labels use 1-based positions offset from the sequence slice.
  // The helper returns whole-character offsets; the renderer applies them at
  // the sequence's 12px monospace advance (not the 10px label font).
  const rulerMarks = dgoaRulerMarks(safeFrame, visibleWindow, positionOffset);

  const yMax = Math.max(1, ...composition.samples.map(sample => sample.total));
  // gh issue #22: reserve one SVG header row per grouping level.
  const headerH = displaySamples.length > 0 ? groupedBands.length * BAND_H : 0;
  const plotTop = PAD_T + headerH;
  const baseY = plotTop + PLOT_H;
  const chartWidth = Math.max(520, PAD_L + displaySamples.length * COL_W + PAD_R);
  const chartHeight = PAD_T + headerH + PLOT_H + PAD_B;
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  function renderBody() {
    if (loading) return slowLoad
      ? <div className="p-3"><ProgressBar label="Loading dgoA allele composition — taking longer than usual" /></div>
      : <ViewerLoading label="Loading dgoA allele composition…" />;
    if (error) return <Notice tone="warn" title="Could not load dgoA allele composition" text={error} onRetry={() => setRetry(value => value + 1)} />;
    if (coverageWarning) return <Notice
      state="source-empty"
      title="dgoA allele data unavailable"
      text="This snapshot does not include the dgoA allele measurement tables. Unavailable data does not indicate biological absence."
    />;
    if (measurements.length === 0) return <Notice
      state="source-empty"
      title="No dgoA allele measurements"
      text="No allele measurements were returned for this snapshot. This does not indicate biological absence."
    />;
    if (selected.size === 0) return <Notice
      state="selection-empty"
      title="Select samples to compare dgoA composition"
      text="Choose samples in Sample Selection, then return to compare their alleles."
      actionLabel="Choose samples"
      onClearFilters={onPickSamples}
    />;
    if (composition.samples.length === 0) return <Notice
      state="filtered-empty"
      title="No dgoA allele measurements for the selected samples"
      text="The snapshot has measurements, but none match this sample selection. Unavailable measurements are not biological absence."
      actionLabel="Choose samples"
      onClearFilters={onPickSamples}
    />;

    return (
      <>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-soft)]">
          <span>{composition.samples.length} sample columns</span>
          <span aria-hidden="true">|</span>
          <span>{composition.groups.filter(group => !group.isOther).length} named variants</span>
          <span aria-hidden="true">|</span>
          <span>relative abundance is computed per sample</span>
          {missingSamples > 0 && <Notice state="partial" title="Partial dgoA allele data" text={`${missingSamples} selected sample(s) have no dgoA measurements. Available samples remain plotted; missing measurements do not indicate biological absence.`} />}
        </div>

        <div ref={figureRef} role="region" aria-label="dgoA composition — scroll horizontally for all samples" tabIndex={0} className="relative min-w-0 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2">
          <svg role="img" aria-label={`dgoA allele composition stacked bars for ${displaySamples.length} samples`} width={chartWidth} height={chartHeight} className="block">
            {groupedBands.map((band, bandIdx) => {
              const bandY = bandIdx * BAND_H;
              return (
                <g key={band.levelKey}>
                  <text x={PAD_L - 6} y={bandY + BAND_H * 0.72} textAnchor="end" fontSize={9} fontWeight={600} fill="var(--text-faint)" style={{ textTransform: 'uppercase', letterSpacing: '0.05em' }}>{band.levelLabel}</text>
                  {band.cells.map(cell => {
                    const cellX = PAD_L + cell.start * COL_W;
                    const cellW = cell.span * COL_W;
                    const maxChars = Math.max(1, Math.floor((cellW - 8) / 6.5));
                    const text = cell.label.length > maxChars ? `${cell.label.slice(0, Math.max(1, maxChars - 1))}\u2026` : cell.label;
                    return (
                      <g key={cell.key}>
                        <rect x={cellX + 1} y={bandY + 1} width={cellW - 2} height={BAND_H - 2} rx={2} fill="var(--surface-2)" stroke="var(--border)" strokeWidth={0.75} />
                        <text x={cellX + cellW / 2} y={bandY + BAND_H * 0.72} textAnchor="middle" fontSize={9} fill="var(--text-faint)">
                          <title>{`${band.levelLabel}: ${cell.label}\n${cell.span} sample${cell.span === 1 ? '' : 's'}`}</title>
                          {text}
                        </text>
                      </g>
                    );
                  })}
                </g>
              );
            })}
            {ticks.map(tick => {
              const y = baseY - tick * PLOT_H;
              return (
                <g key={tick}>
                  <line x1={PAD_L - 6} x2={chartWidth - PAD_R} y1={y} y2={y} stroke="var(--border)" strokeWidth={1} strokeDasharray={tick === 0 ? undefined : '3 4'} />
                  <text x={PAD_L - 10} y={y + 3} textAnchor="end" fontSize={10} fill="var(--text-soft)">
                    {metric === 'relative' ? `${Math.round(tick * 100)}%` : countFormat.format(tick * yMax)}
                  </text>
                </g>
              );
            })}
            {displaySamples.map((sample, sampleIndex) => {
              const x = PAD_L + sampleIndex * COL_W + (COL_W - BAR_W) / 2;
              let cursor = baseY;
              // gh issue #21: exact proportional heights. The old per-segment
              // Math.max(0.6, …) floor added 0.6 px for every nonzero segment,
              // so a many-segment bar overflowed the 100% gridline. A running
              // budget keeps the stack inside the plot and the total truthful.
              let remaining = PLOT_H;
              return (
                <g key={sample.id}>
                  <title>{`${sample.sampleId} / seqorder ${sample.seqorder} / ${countFormat.format(sample.total)} reads`}</title>
                  {sample.segments.map(segment => {
                    const group = composition.groups.find(candidate => candidate.id === segment.groupId);
                    const fraction = metric === 'relative' ? segment.relative : segment.count / yMax;
                    const height = Math.min(remaining, Math.max(0, fraction * PLOT_H));
                    remaining -= height;
                    const y = cursor - height;
                    cursor = y;
                    const id = segment.groupId;
                    const dim = isolated.size > 0 ? !isolated.has(id) : hovered !== null && hovered !== id;
                    const label = group?.label ?? id;
                    const description = `${label}: ${countFormat.format(segment.count)} reads, ${percent(segment.relative)} of ${sample.sampleId} / seqorder ${sample.seqorder}`;
                    return (
                      <rect
                        key={id}
                        x={x}
                        y={y}
                        width={BAR_W}
                        height={height}
                        fill={groupColor(id)}
                        opacity={dim ? 0.16 : 1}
                        stroke="var(--surface)"
                        strokeWidth={0.6}
                        role="button"
                        tabIndex={0}
                        aria-label={description}
                        aria-pressed={isolated.has(id)}
                        style={{ cursor: 'pointer' }}
                        onClick={() => { if (id !== OTHER_GROUP_ID) toggleIsolated(id); }}
                        onKeyDown={event => {
                          if (id === OTHER_GROUP_ID) return;
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            toggleIsolated(id);
                          }
                        }}
                        onMouseEnter={event => { setHovered(id); handleSegmentEnter(event, `${label}\n${countFormat.format(segment.count)} reads, ${percent(segment.relative)}`); }}
                        onMouseLeave={() => { setHovered(null); setTip(null); }}
                      />
                    );
                  })}
                  <text
                    x={x + BAR_W / 2}
                    y={baseY + 14}
                    transform={`rotate(-42 ${x + BAR_W / 2} ${baseY + 14})`}
                    textAnchor="end"
                    fontSize={10}
                    fill="var(--text-soft)"
                  >
                    {clipLabel(sample.sampleId, 20)}
                  </text>
                  <text
                    x={x + BAR_W / 2}
                    y={baseY + 30}
                    transform={`rotate(-42 ${x + BAR_W / 2} ${baseY + 30})`}
                    textAnchor="end"
                    fontSize={9}
                    fill="var(--text-soft)"
                    opacity={0.75}
                  >
                    {sample.seqorder ? `seq ${sample.seqorder}` : ''}
                  </text>
                </g>
              );
            })}
          </svg>
          {tip && (
            <ChartTooltip visible x={tip.x} y={tip.y} transform="translate(-50%, -110%)">{tip.text}</ChartTooltip>
          )}
          <DetailPopover open={detailGroup !== null} onClose={() => setDetailGroup(null)} title={detailGroup ? detailGroup.label : 'Allele details'}>
            {detailGroup && (
              <div className="space-y-1">
                <div><span className="text-[var(--text-faint)]">Total reads (selected samples): </span>{countFormat.format(detailGroup.total)}</div>
                <div><span className="text-[var(--text-faint)]">Group mode: </span>{mode === 'aa' ? 'AA sequence' : 'DNA sequence'}</div>
                {detailGroup.sequences.aa && <div className="break-all"><span className="text-[var(--text-faint)]">AA: </span><span className="font-mono">{detailGroup.sequences.aa}</span></div>}
                {detailGroup.sequences.dna && <div className="break-all"><span className="text-[var(--text-faint)]">DNA: </span><span className="font-mono">{detailGroup.sequences.dna}</span></div>}
                <div className="text-[var(--text-faint)]">Click a bar segment to isolate this allele.</div>
              </div>
            )}
          </DetailPopover>
        </div>

        <div className="max-h-36 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="flex flex-wrap items-center gap-2">
            {composition.groups.map(group => {
              const pressed = isolated.has(group.id);
              const body = (
                <>
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: groupColor(group.id) }} aria-hidden="true" />
                  <span className="max-w-[220px] truncate" title={group.label}>{group.label}</span>
                  <span className="font-mono text-[10px] opacity-70">{countFormat.format(group.total)}</span>
                </>
              );
              if (group.isOther) {
                return (
                  <span key={group.id} className="lims-chip inline-flex items-center gap-1.5 opacity-80" title="Counts folded beyond the per-sample Top-N selection">
                    {body}
                  </span>
                );
              }
              return (
                <span key={group.id} className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    className={cn('lims-toggle inline-flex items-center gap-1.5', pressed && 'ring-1 ring-[var(--accent-500)]', isolated.size > 0 && !pressed && 'opacity-45')}
                    data-on={pressed}
                    aria-pressed={pressed}
                    aria-label={`${pressed ? 'Stop isolating' : 'Isolate'} ${group.label}`}
                    onClick={() => toggleIsolated(group.id)}
                  >
                    {body}
                  </button>
                  <button
                    type="button"
                    className="lims-toolbtn !py-1"
                    title={`Details for ${group.label}`}
                    aria-label={`Details for ${group.label}`}
                    onClick={() => setDetailGroup(group)}
                  >
                    <Info className="h-3.5 w-3.5" />
                  </button>
                </span>
              );
            })}
            {isolated.size > 0 && (
              <button type="button" className="lims-btn lims-btn-ghost text-[11px]" onClick={() => setIsolated(new Set())}>
                Show all
              </button>
            )}
          </div>
        </div>

        {isolated.size > 0 && alignment.rows.length === 0 && <Notice state="filtered-empty" title="No allele alignment matches the current filters" text="The isolated alleles have no alignment rows for this sample selection. Clear isolation to inspect all alleles." onClearFilters={() => setIsolated(new Set())} />}
        {isolated.size > 0 && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold">
                  Selected alleles ({alignment.rows.length})
                </h3>
                <span className="text-[11px] text-[var(--text-soft)]">equal-length, no MSA performed</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="inline-flex overflow-hidden rounded-md border border-[var(--border)]">
                  {(['dna', 'aa'] as DgoAAlignmentView[]).map(candidate => (
                    <button
                      key={candidate}
                      type="button"
                      className={cn('lims-toggle px-2 py-1 text-[11px]', view === candidate && 'ring-1 ring-inset ring-[var(--accent-500)]')}
                      data-on={view === candidate}
                      aria-pressed={view === candidate}
                      aria-label={`${candidate === 'dna' ? 'DNA' : 'AA'} alignment view`}
                      onClick={() => setView(candidate)}
                    >
                      {candidate === 'dna' ? 'DNA' : 'AA'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="lims-btn lims-btn-ghost inline-flex items-center gap-1 text-[11px]"
                  aria-expanded={panelOpen}
                  onClick={() => setPanelOpen(open => !open)}
                >
                  {panelOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
                  {panelOpen ? 'Collapse alignment' : 'Expand alignment'}
                </button>
              </div>
            </div>

            {alignment.substituted && (
              <p className="mb-2 text-[11px] text-[var(--text-soft)]">
                These alleles were grouped by {mode === 'aa' ? 'amino acid change' : 'DNA sequence'}, so the {view === 'aa' ? 'AA' : 'DNA'} sequence shown is the most abundant {view === 'aa' ? 'amino acid' : 'DNA'} member of each group.
              </p>
            )}
            {alignment.warnings.map(warning => (
              <p key={warning} className="mb-1 flex items-start gap-1.5 text-[11px] text-amber-700">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" /> {warning}
              </p>
            ))}

            {panelOpen && alignment.rows.length > 0 && (
              <>
                <div ref={alignmentViewportRef} className="overflow-x-auto">
                  <div className="min-w-max font-mono text-[12px] leading-5">
                    {/* gh issue #23.2: the ruler shares the sequence label
                        spacer, and the positioned ticks use the same 12px
                        monospace advance as the sequence so `ch` offsets line
                        up with residue columns instead of drifting. */}
                    <div className="flex items-start gap-2">
                      <span className="w-40 shrink-0" aria-hidden="true" />
                      <div className="relative h-4 text-[var(--text-soft)]">
                        {rulerMarks.map(mark => (
                          <span
                            key={mark.column}
                            // `ch` is relative to this positioned element's own
                            // font, so keep it at the sequence's 12px monospace
                            // advance; only the inner label is 10px.
                            className="absolute top-0 font-mono text-[12px]"
                            style={{ left: `${mark.offset}ch` }}
                          >
                            <span className="text-[10px] tabular-nums">{mark.position}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                    {visibleRows.map(row => (
                      <div key={row.id} className="flex items-start gap-2">
                        <span className="w-40 shrink-0 truncate font-sans text-[11px] leading-5 text-[var(--text-soft)]" title={row.label}>{row.label}</span>
                        <span className="whitespace-pre" aria-label={`${row.label} sequence`}>
                          {[...row.visible].map((character, index) => {
                            const column = safeFrame + index;
                            return (
                              <span
                                key={column}
                                className={mismatched.has(column) ? 'rounded-sm bg-amber-300/70 text-[var(--text)]' : undefined}
                              >
                                {character}
                              </span>
                            );
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    className="lims-btn lims-btn-ghost inline-flex items-center gap-0.5"
                    aria-label="Previous alignment window"
                    disabled={safeFrame <= 0}
                    onClick={() => setFrame(Math.max(0, safeFrame - 10))}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /> Prev
                  </button>
                  <input
                    type="range"
                    aria-label="Alignment position"
                    min={0}
                    max={maxFrame}
                    value={safeFrame}
                    onChange={event => setFrame(Number(event.target.value))}
                    className="h-1 w-56 accent-[var(--accent-500)]"
                  />
                  <button
                    type="button"
                    className="lims-btn lims-btn-ghost inline-flex items-center gap-0.5"
                    aria-label="Next alignment window"
                    disabled={safeFrame >= maxFrame}
                    onClick={() => setFrame(Math.min(maxFrame, safeFrame + 10))}
                  >
                    Next <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <span className="font-mono">
                    {alignment.length === 0
                      ? '0 of 0'
                      : `${safeFrame + positionOffset}-${Math.min(alignment.length - 1, safeFrame + visibleWindow - 1) + positionOffset} of ${alignment.length} ${view === 'aa' ? 'aa' : 'nt'}`}
                  </span>
                  <span className="text-[var(--text-soft)]">window {visibleWindow} positions</span>
                </div>
              </>
            )}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto bg-[var(--surface-2)] p-3">
      <section className="lims-surface flex min-h-full flex-col gap-3 rounded-xl p-4 shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">dgoA Allele Comparison</h2>
            <p className="text-[11px] text-[var(--text-soft)]">
              Allele composition per (Seqsample, Seqorder), stacked like the verAB library view.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2" data-figure-omit>
            <span className="lims-label">Group by</span>
            <div className="inline-flex overflow-hidden rounded-md border border-[var(--border)]" role="group" aria-label="dgoA grouping">
              {(['aa', 'dna'] as DgoAGroupMode[]).map(candidate => (
                <button
                  key={candidate}
                  type="button"
                  className={cn('lims-toggle px-2.5 py-1 text-xs', mode === candidate && 'ring-1 ring-inset ring-[var(--accent-500)]')}
                  data-on={mode === candidate}
                  aria-pressed={mode === candidate}
                  aria-label={`Group by ${candidate === 'aa' ? 'AA sequence' : 'DNA sequence'}`}
                  onClick={() => setMode(candidate)}
                >
                  {candidate === 'aa' ? 'AA sequence' : 'DNA sequence'}
                </button>
              ))}
            </div>



            <div className="inline-flex overflow-hidden rounded-md border border-[var(--border)]" role="group" aria-label="dgoA abundance metric">
              {(['relative', 'total'] as Metric[]).map(candidate => (
                <button
                  key={candidate}
                  type="button"
                  className={cn('lims-toggle px-2.5 py-1 text-xs', metric === candidate && 'ring-1 ring-inset ring-[var(--accent-500)]')}
                  data-on={metric === candidate}
                  aria-pressed={metric === candidate}
                  onClick={() => setMetric(candidate)}
                >
                  {candidate === 'relative' ? 'Relative' : 'Total count'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* gh issue #22: same sort/group control as the verAB library view. */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2 text-[11px] text-[var(--text-soft)]" data-figure-omit>
          <span className="lims-label mr-1" title="Samples are sorted by the enabled factors from priority 1 onward. Grouped chart headers use the same order.">Sort and group samples by</span>
          {sortOrder.map((key, idx) => {
            const level = SORT_LEVEL_BY_KEY.get(key);
            return (
              <span key={key} className="inline-flex items-center gap-0.5 rounded border border-[var(--accent-300)] bg-[var(--accent-50)] py-0.5 pl-1.5 pr-1 text-[var(--accent-700)]">
                <span className="tabular-nums text-[10px] opacity-70">{idx + 1}.</span>
                <span>{level?.label ?? key}</span>
                <button type="button" onClick={() => moveSortLevel(key, -1)} disabled={idx === 0} className="rounded p-0.5 hover:bg-[var(--surface)] disabled:opacity-30" title="Move to higher priority"><ChevronUp className="h-3 w-3" /></button>
                <button type="button" onClick={() => moveSortLevel(key, 1)} disabled={idx === sortOrder.length - 1} className="rounded p-0.5 hover:bg-[var(--surface)] disabled:opacity-30" title="Move to lower priority"><ChevronDown className="h-3 w-3" /></button>
                <button type="button" onClick={() => disableSortLevel(key)} disabled={sortOrder.length <= 1} className="rounded p-0.5 hover:bg-[var(--surface)] disabled:opacity-30" title="Disable this sort factor"><X className="h-3 w-3" /></button>
              </span>
            );
          })}
          {SORT_LEVELS.filter(level => !sortOrder.includes(level.key)).map(level => (
            <button key={level.key} type="button" onClick={() => enableSortLevel(level.key)} className="lims-toggle !py-1">+ {level.label}</button>
          ))}
          <button type="button" onClick={() => setSortOrder(DEFAULT_SORT)} className="lims-btn lims-btn-ghost !py-1">reset</button>
        </div>

        <div className="flex flex-wrap items-center gap-2" data-figure-omit>
          <ExportFigureMenu
            getTarget={() => figureRef.current}
            title={`AI-ALE dgoA allele composition (${mode === 'aa' ? 'AA' : 'DNA'})`}
            filenameBase={`dgoa-allele-composition-${mode}`}
            disabled={loading || !!error || composition.samples.length === 0}
            compact
          />
          <button
            type="button"
            onClick={exportCsv}
            disabled={composition.samples.length === 0}
            className="lims-btn lims-btn-secondary"
            title="Export the current allele composition as CSV"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
        </div>

        <details className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2" data-figure-omit>
          <summary className="cursor-pointer text-[12px] font-medium">Filters · {topN === 0 ? 'all variants' : `top ${topN} per sample`}</summary>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5">
              <span className="lims-label">Variants per sample</span>
              <select
                className="lims-select text-xs"
                aria-label="Variants per sample"
                value={topN}
                onChange={event => setTopN(Number(event.target.value))}
              >
                <option value={0}>All</option>
                <option value={50}>Top50</option>
                <option value={20}>Top20</option>
                <option value={10}>Top10</option>
              </select>
            </label>
            {topN > 0 && <button className="lims-btn lims-btn-ghost" onClick={() => setTopN(0)}>Clear all filters</button>}
          </div>
        </details>
        {topN > 0 && <span className="lims-chip self-start">Top {topN} variants per sample</span>}

        {!loading && !error && warnings.length > 0 && <Notice state="partial" title="dgoA snapshot coverage notes" text={warnings.join(' ')} />}

        {renderBody()}
        <footer className="text-[12px] text-[var(--text-soft)]">Source: loaded read-only dgoA allele snapshot; composition is per Seqsample / Seqorder. Unavailable measurements do not indicate biological absence.</footer>
      </section>
    </div>
  );
}
