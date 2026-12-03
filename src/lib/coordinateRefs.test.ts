import { describe, expect, it } from 'vitest';
import {
  COORDINATE_REFERENCES,
  DEFAULT_COORDINATE_REFERENCE,
  coordinateReferenceSpec,
  pickCoordinate,
} from './coordinateRefs';

describe('coordinate references (gh issue #19 B2)', () => {
  it('defaults the menu to ncbi', () => {
    expect(DEFAULT_COORDINATE_REFERENCE).toBe('ncbi');
  });

  it('offers exactly original / ncbi / neidle, in that order', () => {
    expect(COORDINATE_REFERENCES.map(c => c.key)).toEqual(['original', 'ncbi', 'neidle']);
    expect(coordinateReferenceSpec('neidle').seqIdField).toBe('neidle_seq_id');
    expect(coordinateReferenceSpec('ncbi').positionField).toBe('ncbi_position');
    // 'original' has no remapped point field: the native row position is used.
    expect(coordinateReferenceSpec('original').positionField).toBeUndefined();
  });

  it('picks the ncbi fields when they are present', () => {
    const c = pickCoordinate(
      { seq_id: 'ACN2586_NSS_2', ncbi_seq_id: 'NC_005966.1', ncbi_position: 111, ncbi_position_start: 110, ncbi_position_end: 112 },
      9999,
      'ncbi',
    );
    expect(c).toEqual({ reference: 'ncbi', seqId: 'NC_005966.1', position: 111, positionStart: 110, positionEnd: 112 });
  });

  it('falls back to the native coordinate when remapped fields are NULL (no locus lost)', () => {
    const c = pickCoordinate(
      { seq_id: 'ACN2586_NSS_2', position_start: 5, position_end: 7, ncbi_seq_id: null, ncbi_position: null, ncbi_position_start: null, ncbi_position_end: null },
      42,
      'ncbi',
    );
    expect(c.reference).toBe('ncbi');
    // The whole remapped system is NULL -> the displayed coordinate is the
    // native point (position and its start/end all collapse to it).
    expect(c.position).toBe(42);
    expect(c.seqId).toBe('ACN2586_NSS_2');
    expect(c.positionStart).toBe(42);
    expect(c.positionEnd).toBe(42);
  });

  it('keeps a remapped start/end span when only the point field is NULL', () => {
    const c = pickCoordinate(
      { seq_id: 'ACN2586_NSS_2', ncbi_position: null, ncbi_position_start: 110, ncbi_position_end: 112 },
      42,
      'ncbi',
    );
    expect(c.position).toBe(42);
    expect(c.positionStart).toBe(110);
    expect(c.positionEnd).toBe(112);
  });

  it('original uses the native row position and seq_id', () => {
    const c = pickCoordinate({ seq_id: 'NC_005966', position_start: 3, position_end: 3 }, 42, 'original');
    expect(c).toEqual({ reference: 'original', seqId: 'NC_005966', position: 42, positionStart: 3, positionEnd: 3 });
  });

  it('an empty detail still keeps the native position (row never dropped)', () => {
    expect(pickCoordinate(undefined, 7, 'neidle').position).toBe(7);
    expect(pickCoordinate({}, undefined, 'ncbi').position).toBeUndefined();
  });

  it('accepts TEXT-stored remapped coordinates (e.g. "116175.0")', () => {
    const c = pickCoordinate(
      { seq_id: 'ACN3500_NSS', ncbi_seq_id: 'NC_005966.1', ncbi_position: '116175.0', ncbi_position_start: '116175.0', ncbi_position_end: '116176.0' },
      42,
      'ncbi',
    );
    expect(c.position).toBe(116175);
    expect(c.positionStart).toBe(116175);
    expect(c.positionEnd).toBe(116176);
    expect(c.seqId).toBe('NC_005966.1');
  });
});
