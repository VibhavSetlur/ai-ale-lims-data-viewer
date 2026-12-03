import { describe, expect, it } from 'vitest';
import { labelGene } from './aggregate';

type Row = Parameters<typeof labelGene>[0];
const row = (over: Partial<Row>): Row => over as Row;

describe('labelGene precedence (gh issue #19 B1)', () => {
  it('prefers gene_name_curated over locus_tag', () => {
    expect(labelGene(row({ gene_name_curated: 'curatedA', locus_tag: 'locusA', gene_name: 'gA', gene_product: 'pA' }))).toBe('curatedA');
  });

  it('falls back to locus_tag when curated is null or empty', () => {
    expect(labelGene(row({ gene_name_curated: null, locus_tag: 'locusA', gene_name: 'gA' }))).toBe('locusA');
    expect(labelGene(row({ gene_name_curated: '', locus_tag: 'locusA' }))).toBe('locusA');
  });

  it('keeps the legacy fallbacks only when BOTH curated and locus_tag are empty', () => {
    expect(labelGene(row({ gene_name_curated: null, locus_tag: null, gene_name: 'gA' }))).toBe('gA');
    expect(labelGene(row({ locus_tag: '', gene_name: '', gene_product: 'pA' }))).toBe('pA');
    expect(labelGene(row({}))).toBe('unknown');
  });
});
