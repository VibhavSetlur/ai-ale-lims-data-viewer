'use client';

import React from 'react';
import { tooltipTransform } from './viewerMath';

/**
 * Dashed crosshair drawn over an SVG plot at the hovered point. Render inside
 * the plot's <svg>, sized to the plot area. Purely presentational.
 */
export function Crosshair({
  x,
  y,
  plotHeight,
  plotWidth,
}: {
  x: number;
  y: number;
  plotHeight: number;
  plotWidth: number;
}) {
  return (
    <g className="pointer-events-none" aria-hidden="true">
      <line
        x1={x} y1={0} x2={x} y2={plotHeight}
        stroke="var(--border-strong)" strokeWidth={1} strokeDasharray="3 3"
      />
      <line
        x1={0} y1={y} x2={plotWidth} y2={y}
        stroke="var(--border-strong)" strokeWidth={1} strokeDasharray="3 3"
      />
    </g>
  );
}

/**
 * Floating tooltip bubble for charts, positioned in container-relative
 * pixels (the parent must be `relative`). `flipX`/`flipY` keep the bubble
 * inside the plot near the edges. Renders nothing while `visible` is false.
 */
export default function ChartTooltip({
  visible,
  x,
  y,
  flipX = false,
  flipY = false,
  transform,
  children,
}: {
  visible: boolean;
  x: number;
  y: number;
  flipX?: boolean;
  flipY?: boolean;
  /** Placement override; defaults to the edge-aware tooltipTransform. */
  transform?: string;
  children: React.ReactNode;
}) {
  if (!visible) return null;
  return (
    <div
      className="pointer-events-none absolute z-40 rounded bg-[var(--text)]/95 px-2 py-1 font-mono text-[11px] text-[var(--paper-0)] shadow-lg ring-1 ring-[var(--border)]"
      style={{ left: x, top: y, transform: transform ?? tooltipTransform(flipX, flipY), whiteSpace: 'pre' }}
      role="status"
    >
      {children}
    </div>
  );
}
