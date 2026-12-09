import { describe, expect, it } from 'vitest';
import { migrateActiveView, navigationSections, navigationSectionsForTables, restoreActiveView } from './navigation';

describe('homepage navigation restoration', () => {
  it.each([
    ['tables', 'tables'],
    ['mutations', 'viewer:samples'],
    ['plateDesign', 'plateDesign'],
  ])('restores legacy %s', (stored, expected) => {
    expect(restoreActiveView(stored, 'growth')).toBe(expected);
  });

  it.each(navigationSections.flatMap(section => section.items).map(item => [item.view]))(
    'keeps explicit %s ahead of stale inner plate routing', view => {
      expect(restoreActiveView(view, 'plateDesign')).toBe(view);
      expect(restoreActiveView(view, 'growth')).toBe(view);
    },
  );

  it('restores the historic plate tab only without a top-level destination', () => {
    expect(restoreActiveView(null, 'plateDesign')).toBe('plateDesign');
    expect(restoreActiveView('mutations', 'plateDesign')).toBe('viewer:samples');
    expect(restoreActiveView('invalid', 'plateDesign')).toBe('projectOverview');
  });

  it('falls back deterministically without accepting unrecognized destinations', () => {
    expect(migrateActiveView(null)).toBe('projectOverview');
    expect(migrateActiveView('invalid')).toBe('projectOverview');
    expect(restoreActiveView(null, 'growth')).toBe('projectOverview');
  });

  it('offers assay viewers only when their source tables are present', () => {
    const views = (tables: string[] | null) => navigationSectionsForTables(navigationSections, tables)
      .flatMap(section => section.items.map(item => item.view));

    const full = views(['verAB_barcodes', 'dgoA_lib_variants']);
    expect(full).toContain('viewer:verAB');
    expect(full).toContain('viewer:dgoA');

    const trim = views(['Mutations', 'Samples']);
    expect(trim).not.toContain('viewer:verAB');
    expect(trim).not.toContain('viewer:dgoA');
    expect(trim).toContain('viewer:samples');
    expect(trim).toContain('viewer:copyNumber');
    expect(trim).toContain('tables');
  });

  it('hides assay viewers while the table inventory is unknown', () => {
    const views = navigationSectionsForTables(navigationSections, null)
      .flatMap(section => section.items.map(item => item.view));
    expect(views).not.toContain('viewer:verAB');
    expect(views).not.toContain('viewer:dgoA');
    expect(views).toContain('viewer:samples');
  });
});
