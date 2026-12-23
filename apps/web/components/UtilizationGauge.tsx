'use client';

import { useEffect, useState } from 'react';

type Props = {
  value: number;
};

function colorFor(value: number): string {
  if (value >= 100) return 'var(--danger)';
  if (value >= 80) return 'var(--accent)';
  return 'var(--success)';
}

export function UtilizationGauge({ value }: Props) {
  const clamped = Math.max(0, Math.min(value, 100));
  const [animated, setAnimated] = useState(0);

  useEffect(() => {
    // Animate on mount and when value changes.
    const id = window.requestAnimationFrame(() => setAnimated(clamped));
    return () => window.cancelAnimationFrame(id);
  }, [clamped]);

  const size = 260;
  const stroke = 16;
  const radius = (size - stroke) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const semiCircumference = Math.PI * radius;
  const dashOffset = semiCircumference * (1 - animated / 100);
  const color = colorFor(value);

  return (
    <div
      className="mx-auto w-[200px] md:w-[260px]"
      role="img"
      aria-label={`Bond utilization: ${value}%`}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <svg
        viewBox={`0 0 ${size} ${size / 2 + stroke}`}
        width="100%"
        height="auto"
        className="block"
      >
        <g transform={`translate(0, ${stroke / 2})`}>
          <path
            d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
            fill="none"
            stroke="var(--border)"
            strokeWidth={stroke}
            strokeLinecap="round"
          />
          <path
            d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={semiCircumference}
            strokeDashoffset={dashOffset}
            style={{ transition: 'stroke-dashoffset 700ms ease, stroke 300ms ease' }}
          />
        </g>
        <text
          x={cx}
          y={cy - 6}
          textAnchor="middle"
          className="fill-[var(--foreground)]"
          style={{ fontSize: '34px', fontWeight: 700 }}
        >
          {value}%
        </text>
        <text
          x={cx}
          y={cy + 18}
          textAnchor="middle"
          className="fill-[var(--muted)]"
          style={{ fontSize: '12px' }}
        >
          Bond Utilization
        </text>
      </svg>
    </div>
  );
}
