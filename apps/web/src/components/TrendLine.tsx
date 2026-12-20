// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

/** A small line of daily values, scaled to the busiest day. Decorative: the number is beside it. */
export function TrendLine({ values, className = '' }: { values: number[]; className?: string }) {
  if (values.length < 2 || values.every((v) => v === 0)) return null;
  const max = Math.max(1, ...values);
  const w = 88;
  const h = 32;
  const points = values
    .map(
      (v, i) =>
        `${((i / (values.length - 1)) * (w - 4) + 2).toFixed(1)},${(h - 3 - (v / max) * (h - 6)).toFixed(1)}`
    )
    .join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className={className} aria-hidden>
      <polyline
        points={points}
        fill="none"
        stroke="var(--primary)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
