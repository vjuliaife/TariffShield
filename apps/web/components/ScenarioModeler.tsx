'use client';

import { useMemo, useState } from 'react';
import { stroopsToXlm } from '@/lib/api';

export function ScenarioModeler({
  currentRequiredStroops,
  currentCollateralStroops,
  onClose,
  onDepositShortfall,
}: {
  currentRequiredStroops: string;
  currentCollateralStroops: string;
  onClose: () => void;
  onDepositShortfall: (xlm: string) => void;
}) {
  const [increase, setIncrease] = useState(0);
  const scenario = useMemo(() => {
    const required = Number(currentRequiredStroops);
    const collateral = Number(currentCollateralStroops);
    const nextRequired = required * (1 + increase / 100);
    const shortfall = Math.max(nextRequired - collateral, 0);
    const excess = Math.max(collateral - nextRequired, 0);
    return {
      currentRequired: required,
      nextRequired,
      delta: nextRequired - required,
      shortfall,
      excess,
      utilization: nextRequired ? (collateral / nextRequired) * 100 : 0,
    };
  }, [currentRequiredStroops, currentCollateralStroops, increase]);

  const xlm = (stroops: number) => stroopsToXlm(String(Math.round(stroops)));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="scenario-title">
      <div className="w-full max-w-2xl rounded-lg border border-border bg-card p-5 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="scenario-title" className="text-lg font-semibold">Tariff scenario modeler</h2>
            <p className="mt-1 text-sm text-muted">Read-only estimate. Nothing is submitted until you choose a deposit.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-md border border-border px-2 py-1 text-sm hover:bg-background" aria-label="Close">×</button>
        </div>
        <label className="mt-6 block">
          <div className="flex items-center justify-between text-sm font-medium">
            <span>Tariff increase</span><span className="font-mono text-accent">+{increase}%</span>
          </div>
          <input aria-label="Tariff increase percentage" className="mt-3 w-full accent-accent" type="range" min="0" max="300" step="5" value={increase} onChange={(e) => setIncrease(Number(e.target.value))} />
          <div className="mt-1 flex justify-between text-xs text-muted"><span>0%</span><span>300%</span></div>
        </label>
        <div className="mt-5 overflow-x-auto rounded-md border border-border">
          <table className="w-full min-w-[28rem] text-left text-sm">
            <thead className="bg-background text-xs uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Metric</th><th className="px-3 py-2">Current</th><th className="px-3 py-2">Estimated</th><th className="px-3 py-2">Delta</th></tr></thead>
            <tbody className="divide-y divide-border">
              <tr><th className="px-3 py-2 font-medium">Required collateral</th><td className="px-3 py-2 font-mono">{xlm(scenario.currentRequired)} XLM</td><td className="px-3 py-2 font-mono">{xlm(scenario.nextRequired)} XLM</td><td className="px-3 py-2 font-mono">+{xlm(scenario.delta)} XLM</td></tr>
              <tr><th className="px-3 py-2 font-medium">Posted collateral</th><td className="px-3 py-2 font-mono">{xlm(Number(currentCollateralStroops))} XLM</td><td className="px-3 py-2 font-mono">{scenario.utilization.toFixed(1)}% utilized</td><td className="px-3 py-2">{scenario.shortfall > 0 ? `Shortfall ${xlm(scenario.shortfall)} XLM` : `Excess ${xlm(scenario.excess)} XLM`}</td></tr>
            </tbody>
          </table>
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-xs text-muted">Estimated / Not Submitted</span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-2 text-sm hover:bg-background">Close</button>
            <button type="button" disabled={scenario.shortfall <= 0} onClick={() => onDepositShortfall(xlm(scenario.shortfall))} className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40">Deposit {scenario.shortfall > 0 ? `${xlm(scenario.shortfall)} XLM` : '—'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
