'use client';

import { useMemo, useState } from 'react';
import { stroopsToXlm, type ImporterDetail } from '@/lib/api';
import { Stat } from '@/components/Stat';

type PortfolioRow = {
  importerId: string;
  required: bigint;
  posted: bigint;
  yieldAccrued: bigint;
  utilization: number;
};

export function PortfolioSummary({ details }: { details: ImporterDetail[] }) {
  const [expanded, setExpanded] = useState(false);

  const rows = useMemo<PortfolioRow[]>(
    () =>
      details.map((d) => {
        const required = BigInt(d.onChainAccount.requiredCollateral || '0');
        const posted = BigInt(d.onChainAccount.collateralBalance || '0');
        const yieldAccrued = BigInt(d.onChainAccount.yieldAccrued || '0');
        const utilization = required === 0n ? 0 : Number((posted * 10000n) / required) / 100;
        return { importerId: d.importer.id, required, posted, yieldAccrued, utilization };
      }),
    [details]
  );

  const agg = useMemo(() => {
    const totalRequired = rows.reduce((a, r) => a + r.required, 0n);
    const totalPosted = rows.reduce((a, r) => a + r.posted, 0n);
    const totalYield = rows.reduce((a, r) => a + r.yieldAccrued, 0n);
    const atShortfall = rows.filter((r) => r.utilization >= 100).length;
    const utilization = totalRequired === 0n ? 0 : Number((totalPosted * 10000n) / totalRequired) / 100;
    const bands = {
      under70: rows.filter((r) => r.utilization < 70).length,
      b70to85: rows.filter((r) => r.utilization >= 70 && r.utilization < 85).length,
      b85to100: rows.filter((r) => r.utilization >= 85 && r.utilization < 100).length,
      over100: rows.filter((r) => r.utilization >= 100).length,
    };
    return { totalRequired, totalPosted, totalYield, atShortfall, utilization, bands };
  }, [rows]);

  const total = rows.length || 1;
  const bars = [
    { label: '< 70%', value: agg.bands.under70, color: 'var(--success)' },
    { label: '70–85%', value: agg.bands.b70to85, color: 'var(--accent)' },
    { label: '85–100%', value: agg.bands.b85to100, color: 'var(--warning, #d97706)' },
    { label: '> 100%', value: agg.bands.over100, color: 'var(--danger)' },
  ];

  return (
    <section className="mt-6 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--foreground)]">Portfolio analytics</h2>
          <p className="text-xs text-[var(--muted)]">Aggregated from managed importer accounts.</p>
        </div>
        <button
          type="button"
          className="text-xs text-[var(--accent)] hover:underline sm:hidden"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls="portfolio-analytics-body"
        >
          {expanded ? 'Hide analytics' : 'Show analytics'}
        </button>
      </div>

      <div className={`${expanded ? 'block' : 'hidden sm:block'} mt-4`} id="portfolio-analytics-body">
        <div className="grid gap-4 sm:grid-cols-5">
          <Stat label="Total required" value={`${stroopsToXlm(agg.totalRequired)} XLM`} />
          <Stat label="Total posted" value={`${stroopsToXlm(agg.totalPosted)} XLM`} />
          <Stat label="Total yield accrued" value={`${stroopsToXlm(agg.totalYield)} XLM`} accent="success" />
          <Stat label="Importers at shortfall" value={String(agg.atShortfall)} accent={agg.atShortfall > 0 ? 'danger' : 'success'} />
          <Stat label="Portfolio utilization" value={`${agg.utilization.toFixed(2)}%`} accent={agg.utilization >= 100 ? 'danger' : undefined} />
        </div>

        <div className="mt-5">
          <div className="flex items-center justify-between text-xs text-[var(--muted)]">
            <span>Coverage distribution</span>
            <span>{rows.length} importer{rows.length === 1 ? '' : 's'}</span>
          </div>
          <div className="mt-2 flex h-4 overflow-hidden rounded-full border border-[var(--border)] bg-[var(--background)]" aria-label="Coverage distribution chart">
            {bars.map((b) => (
              <div
                key={b.label}
                style={{ width: `${(b.value / total) * 100}%`, backgroundColor: b.color }}
                title={`${b.label}: ${b.value}`}
              />
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--muted)]">
            {bars.map((b) => (
              <span key={b.label} className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: b.color }} aria-hidden="true" />
                {b.label}: {b.value}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-3 text-xs text-[var(--muted)] sm:hidden">
        {!expanded && (
          <span>
            {rows.length} importers · {agg.atShortfall} at shortfall · {agg.utilization.toFixed(2)}% utilization
          </span>
        )}
      </div>
    </section>
  );
}
