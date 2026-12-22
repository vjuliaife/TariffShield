'use client';

import { useEffect, useMemo, useState } from 'react';
import { api, stroopsToXlm } from '@/lib/api';
import { formatUsd } from '@/lib/api';

type Mode = 'simple' | 'compound';

function formatXlm(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const frac = (stroops % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

function computeProjectedStroops(
  collateralStroops: bigint,
  apyPercent: number,
  days: number,
  mode: Mode
): bigint {
  if (collateralStroops <= 0n || !Number.isFinite(apyPercent) || apyPercent <= 0 || days <= 0) return 0n;
  const rate = apyPercent / 100;
  if (mode === 'compound') {
    const factor = Math.pow(1 + rate / 365, days) - 1;
    if (!Number.isFinite(factor) || factor <= 0) return 0n;
    return BigInt(Math.floor(Number(collateralStroops) * factor));
  }
  const yieldStroops = (Number(collateralStroops) * rate * days) / 365;
  if (!Number.isFinite(yieldStroops) || yieldStroops <= 0) return 0n;
  return BigInt(Math.floor(yieldStroops));
}

export function YieldCalculator({
  currentCollateralStroops,
  currentApyPercent = 5,
}: {
  currentCollateralStroops: string;
  currentApyPercent?: number;
}) {
  const [collateralXlm, setCollateralXlm] = useState(() => stroopsToXlm(currentCollateralStroops));
  const [apy, setApy] = useState(() => String(currentApyPercent));
  const [days, setDays] = useState(30);
  const [mode, setMode] = useState<Mode>('simple');
  const [debounced, setDebounced] = useState({ collateralXlm, apy, days, mode });
  const [xlmPrice, setXlmPrice] = useState<number | null>(null);

  useEffect(() => {
    setCollateralXlm(stroopsToXlm(currentCollateralStroops));
  }, [currentCollateralStroops]);

  useEffect(() => {
    setApy(String(currentApyPercent));
  }, [currentApyPercent]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebounced({ collateralXlm, apy, days, mode });
    }, 300);
    return () => window.clearTimeout(t);
  }, [collateralXlm, apy, days, mode]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await api.getXlmPrice();
        if (!cancelled && r && typeof r.usd === 'number' && Number.isFinite(r.usd)) {
          setXlmPrice(r.usd);
        }
      } catch {
        // price is optional; ignore when unavailable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const projected = useMemo(() => {
    const collateralNum = Number(debounced.collateralXlm);
    const apyNum = Number(debounced.apy);
    const safeDays = Math.min(365, Math.max(1, Math.round(debounced.days)));
    const collateralStroops =
      Number.isFinite(collateralNum) && collateralNum >= 0
        ? BigInt(Math.floor(collateralNum * 10_000_000))
        : 0n;
    const yieldStroops = computeProjectedStroops(collateralStroops, apyNum, safeDays, debounced.mode);
    return { yieldStroops, safeDays };
  }, [debounced]);

  const projectedXlm = stroopsToXlm(projected.yieldStroops.toString());
  const projectedUsd =
    xlmPrice !== null ? formatUsd(Number(projectedXlm) * xlmPrice) : null;

  const daysValue = Math.min(365, Math.max(1, days));

  return (
    <div className="space-y-3">
        <label className="block">
          <span className="block text-xs font-medium text-[var(--muted)]">Posted collateral (XLM)</span>
          <input
            type="number"
            min="0"
            step="any"
            value={collateralXlm}
            onChange={(e) => setCollateralXlm(e.target.value)}
            className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
            aria-label="Posted collateral in XLM"
          />
        </label>

        <label className="block">
          <span className="block text-xs font-medium text-[var(--muted)]">APY (%)</span>
          <input
            type="number"
            min="0"
            step="any"
            value={apy}
            onChange={(e) => setApy(e.target.value)}
            className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
            aria-label="Annual percentage yield"
          />
        </label>

        <div>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="yield-days" className="block text-xs font-medium text-[var(--muted)]">
              Days
            </label>
            <span className="text-xs text-[var(--muted)]">{daysValue} days</span>
          </div>
          <input
            id="yield-days"
            type="range"
            min={1}
            max={365}
            value={daysValue}
            onChange={(e) => setDays(Number(e.target.value))}
            className="mt-2 w-full accent-[var(--accent)]"
            aria-label="Projection days"
          />
          <input
            type="number"
            min={1}
            max={365}
            value={daysValue}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) setDays(Math.min(365, Math.max(1, Math.round(n))));
            }}
            className="mt-2 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
            aria-label="Projection days numeric input"
          />
        </div>

        <div>
          <span className="block text-xs font-medium text-[var(--muted)]">Interest mode</span>
          <div className="mt-1 inline-flex rounded-md border border-[var(--border)] p-0.5">
            <button
              type="button"
              onClick={() => setMode('simple')}
              className={`rounded px-3 py-1.5 text-xs font-medium ${mode === 'simple' ? 'bg-[var(--accent)] text-[var(--accent-foreground)]' : 'text-[var(--muted)] hover:text-[var(--foreground)]'}`}
              aria-pressed={mode === 'simple'}
            >
              Simple
            </button>
            <button
              type="button"
              onClick={() => setMode('compound')}
              className={`rounded px-3 py-1.5 text-xs font-medium ${mode === 'compound' ? 'bg-[var(--accent)] text-[var(--accent-foreground)]' : 'text-[var(--muted)] hover:text-[var(--foreground)]'}`}
              aria-pressed={mode === 'compound'}
            >
              Compound
            </button>
          </div>
        </div>

        <div className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3">
          <p className="text-xs uppercase tracking-wide text-[var(--muted)]">Projected yield</p>
          <p className="mt-1 text-xl font-semibold text-[var(--success)]">{projectedXlm} XLM</p>
          {projectedUsd ? <p className="mt-1 text-xs text-[var(--muted)]">≈ {projectedUsd} USD</p> : null}
          <p className="mt-1 text-xs text-[var(--muted)]">
            {mode === 'compound' ? 'Daily compounding' : 'Simple interest'} over {projected.safeDays} day{projected.safeDays === 1 ? '' : 's'}.
          </p>
        </div>
      </div>
  );
}
