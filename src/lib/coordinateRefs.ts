/**
 * coordinateRefs.ts — shared, client-safe description of the coordinate
 * reference systems a mutation row can be displayed in (gh issue #19 B2).
 *
 * The /api/mutations payload carries the native breseq coordinate (seq_id /
 * position / position_start / position_end) PLUS the remapped ncbi_* and
 * neidle_* columns additively in each row's `detail`, so both the dynamic
 * route and the static baked artifacts can switch the displayed locus without
 * dropping rows or removing fields. This module is pure (no next/server, no
 * DB imports) so the client component and the API layer share one definition.
 */

export type CoordinateReferenceKey = 'original' | 'ncbi' | 'neidle';

export interface CoordinateReferenceSpec {
  key: CoordinateReferenceKey;
  /** Short menu label shown in the Compare Mutations toolbar. */
  label: string;
  /** `detail` field carrying the reference seq id for this coordinate system. */
  seqIdField: string;
  /**
   * `detail` field carrying the point coordinate. Undefined for 'original':
   * the native point coordinate lives on the row's top-level `position`, not
   * in `detail`, so the caller passes it in as `nativePosition`.
   */
  positionField?: string;
  positionStartField: string;
  positionEndField: string;
}

export const COORDINATE_REFERENCES: readonly CoordinateReferenceSpec[] = [
  {
    key: 'original',
    label: 'original (breseq reference)',
    seqIdField: 'seq_id',
    positionStartField: 'position_start',
    positionEndField: 'position_end',
  },
  {
    key: 'ncbi',
    label: 'ncbi (NC_005966.1)',
    seqIdField: 'ncbi_seq_id',
    positionField: 'ncbi_position',
    positionStartField: 'ncbi_position_start',
    positionEndField: 'ncbi_position_end',
  },
  {
    key: 'neidle',
    label: 'neidle (NC_005966)',
    seqIdField: 'neidle_seq_id',
    positionField: 'neidle_position',
    positionStartField: 'neidle_position_start',
    positionEndField: 'neidle_position_end',
  },
];

/** gh issue #19 B2: the coordinate menu defaults to ncbi. */
export const DEFAULT_COORDINATE_REFERENCE: CoordinateReferenceKey = 'ncbi';

export function coordinateReferenceSpec(ref: CoordinateReferenceKey): CoordinateReferenceSpec {
  return COORDINATE_REFERENCES.find(c => c.key === ref) ?? COORDINATE_REFERENCES[0];
}

export interface PickedCoordinate {
  reference: CoordinateReferenceKey;
  seqId?: string;
  position?: number;
  positionStart?: number;
  positionEnd?: number;
}

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  // Remapped coordinate columns can be stored as TEXT (observed: '116175.0'),
  // so accept numeric strings too — otherwise switching the reference would
  // silently fall back to the native coordinate even when remapped data exists.
  if (typeof v === 'string') {
    const t = v.trim();
    if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) {
      const n = Number(t);
      if (Number.isFinite(n)) return n;
    }
  }
  return undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

/**
 * Pick the displayed coordinate for one mutation row under the chosen
 * reference. Remapped columns (ncbi_* / neidle_*) are NULL for calls that were
 * never remapped, so every field falls back to the native breseq value —
 * switching references never drops a row's locus (gh issue #19 B2).
 */
export function pickCoordinate(
  detail: object | undefined,
  nativePosition: number | undefined,
  ref: CoordinateReferenceKey,
): PickedCoordinate {
  const d = (detail ?? {}) as Record<string, unknown>;
  const spec = coordinateReferenceSpec(ref);
  const seqId = str(d[spec.seqIdField]) ?? str(d.seq_id);
  const position = (spec.positionField ? num(d[spec.positionField]) : undefined) ?? nativePosition;
  const positionStart = num(d[spec.positionStartField]) ?? position;
  const positionEnd = num(d[spec.positionEndField]) ?? positionStart;
  return { reference: spec.key, seqId, position, positionStart, positionEnd };
}
