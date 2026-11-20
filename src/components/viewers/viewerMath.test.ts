import { describe, expect, it } from 'vitest';
import { clampPercent, tooltipTransform } from './viewerMath';

describe('tooltipTransform', () => {
  it('offsets right/below the point by default', () => {
    expect(tooltipTransform(false, false)).toBe('translate(18px, calc(-100% - 14px))');
  });
  it('flips left when near the right edge', () => {
    expect(tooltipTransform(true, false)).toBe('translate(calc(-100% - 18px), calc(-100% - 14px))');
  });
  it('flips below when near the top edge', () => {
    expect(tooltipTransform(false, true)).toBe('translate(18px, 20px)');
  });
});

describe('clampPercent', () => {
  it('passes undefined through for indeterminate bars', () => {
    expect(clampPercent(undefined)).toBeUndefined();
  });
  it('clamps into 0..100', () => {
    expect(clampPercent(-5)).toBe(0);
    expect(clampPercent(42)).toBe(42);
    expect(clampPercent(250)).toBe(100);
  });
  it('treats NaN as indeterminate', () => {
    expect(clampPercent(NaN)).toBeUndefined();
  });
});
