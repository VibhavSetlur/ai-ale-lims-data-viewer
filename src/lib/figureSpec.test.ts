import { describe, expect, it } from 'vitest';
import { buildPdfBlob, defaultOptionsForSpec, figureFilename, renderFigureSpecSvg, type LineChartFigureSpec } from './figureSpec';

describe('line chart figure export', () => {
  it('preserves complete lineage labels and makes room for every legend row', () => {
    const longLabel = 'DEL 6kb ACN3560 lineage with a complete sample name';
    const spec: LineChartFigureSpec = {
      kind: 'lineChart',
      title: 'Copy number trend',
      series: Array.from({ length: 15 }, (_, index) => ({
        id: `sample-${index}`,
        label: index === 0 ? longLabel : `sample-${index}`,
        color: '#2563eb',
        points: [{ x: index, y: index + 1 }],
      })),
    };

    const svg = renderFigureSpecSvg(spec, defaultOptionsForSpec(spec));

    expect(svg).toContain(longLabel);
    expect(svg).not.toContain('DEL 6kb ACN3560 line…');
    expect(svg).toContain('sample-14');
    expect(svg).not.toContain('+ 1 more lineages');
  });

  it('applies the edited title to the SVG text (Phase 2.6 P5 export presets)', () => {
    const spec: LineChartFigureSpec = {
      kind: 'lineChart',
      title: 'original title',
      series: [{ id: 's1', label: 's1', color: '#2563eb', points: [{ x: 0, y: 1 }] }],
    };
    const options = { ...defaultOptionsForSpec(spec), title: 'P5-EDITED-TITLE-9f3a' };
    const svg = renderFigureSpecSvg(spec, options);
    expect(svg).toContain('P5-EDITED-TITLE-9f3a');
    expect(svg).not.toContain('original title');
  });

  it('figureFilename supports the pdf extension', () => {
    expect(figureFilename('My Fig 2', 'pdf')).toMatch(/^my-fig-2-\d{8}-\d{4}\.pdf$/);
    expect(figureFilename('My Fig 2')).toMatch(/\.png$/);
  });

  it('buildPdfBlob emits a structurally valid one-page PDF (Phase 2.6 P5)', async () => {
    const pageWpt = 89 * 72 / 25.4; // 89 mm single column
    const pageHpt = pageWpt * 0.5;
    const blob = buildPdfBlob(10, 5, new Uint8Array(150), pageWpt, pageHpt);
    expect(blob.type).toBe('application/pdf');
    const buf = new Uint8Array(await blob.arrayBuffer());
    const head = new TextDecoder().decode(buf.slice(0, 5));
    expect(head).toBe('%PDF-');
    const text = new TextDecoder().decode(buf);
    expect(text.endsWith('%%EOF\n')).toBe(true);
    expect(text).toContain('/Type /Catalog');
    expect(text).toContain('/Subtype /Image');
    expect(text).toContain('/FlateDecode');
    expect(text).toContain(`/Width 10 /Height 5`);
    expect(text).toMatch(new RegExp(`/MediaBox \\[0 0 ${pageWpt.toFixed(3)} ${pageHpt.toFixed(3)}\\]`));
    expect(text).toContain('/DeviceRGB');
  });
});
