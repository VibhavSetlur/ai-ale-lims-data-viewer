import { describe, expect, it } from 'vitest';
import { migrateActiveView, navigationSections, restoreActiveView } from './navigation';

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
});
