import { describe, expect, it } from 'vitest';
import { parseCsv, parseCsvRecords } from './csv';

describe('parseCsv', () => {
  it('parses a simple table', () => {
    expect(parseCsv('a,b\n1,2\n3,4\n')).toEqual({
      header: ['a', 'b'],
      rows: [['1', '2'], ['3', '4']],
    });
  });

  it('keeps quoted commas and escaped quotes intact', () => {
    const { header, rows } = parseCsv('gene,note\n"aroG, aroF",said "no"\n');
    expect(header).toEqual(['gene', 'note']);
    expect(rows[0]).toEqual(['aroG, aroF', 'said "no"']);
  });

  it('keeps embedded newlines inside quoted fields', () => {
    const { rows } = parseCsv('id,sequence\nACN1,"atgc\natgc"\n');
    expect(rows[0][1]).toBe('atgc\natgc');
  });

  it('handles CRLF line endings and a trailing newline', () => {
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual({ header: ['a', 'b'], rows: [['1', '2']] });
  });

  it('preserves empty fields, including trailing ones', () => {
    expect(parseCsv('a,b,c\n1,,3\n,,\n')).toEqual({
      header: ['a', 'b', 'c'],
      rows: [['1', '', '3'], ['', '', '']],
    });
  });

  it('drops blank lines but not rows of empty fields', () => {
    expect(parseCsv('a\n\n1\n\n2\n').rows).toEqual([['1'], ['2']]);
  });

  it('strips a UTF-8 BOM from the first header', () => {
    expect(parseCsv('\uFEFFstrain,note\nACN1,x\n').header).toEqual(['strain', 'note']);
  });

  it('pads short rows to the header width', () => {
    expect(parseCsv('a,b,c\n1,2\n').rows).toEqual([['1', '2', '']]);
  });

  it('returns an empty result for empty input', () => {
    expect(parseCsv('')).toEqual({ header: [], rows: [] });
  });
});

describe('parseCsvRecords', () => {
  it('keys rows by header and disambiguates duplicate names', () => {
    const records = parseCsvRecords('id,value,value\n1,x,y\n');
    expect(records).toEqual([{ id: '1', value: 'x', 'value (3)': 'y' }]);
  });
});
