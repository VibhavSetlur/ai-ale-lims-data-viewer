/**
 * Pure helpers shared by the viewer primitives (Tooltip, DetailPopover,
 * ChartTooltip, ProgressBar). Kept DOM-free so they can be unit-tested in the
 * node vitest environment.
 */

/**
 * CSS transform for a floating chart tooltip bubble, matching the placement
 * the viewers already used inline: offset to the right/below the point, or
 * flipped to the left/above when near the plot edge.
 */
export function tooltipTransform(flipX: boolean, flipY: boolean): string {
  return `translate(${flipX ? 'calc(-100% - 18px)' : '18px'}, ${flipY ? '20px' : 'calc(-100% - 14px)'})`;
}

/**
 * Clamp a progress value to the valid 0..100 percent range. `undefined`
 * passes through so callers can express an indeterminate bar.
 */
export function clampPercent(value: number | undefined): number | undefined {
  if (value === undefined || Number.isNaN(value)) return undefined;
  return Math.min(100, Math.max(0, value));
}
