'use client';

import { useEffect, useState } from 'react';
import { Skeleton } from './Skeleton';

type HorizonTransaction = { ledger: number; created_at: string; fee_charged: string; memo?: string | null; successful: boolean; operations?: Array<{ type: string; amount?: string; asset_code?: string; from?: string; to?: string; source_account?: string }> };

export function StellarTxWidget({ hash, onClose }: { hash: string | null; onClose: () => void }) {
  const [tx, setTx] = useState<HorizonTransaction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const base = process.env.NEXT_PUBLIC_STELLAR_NETWORK === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org';

  useEffect(() => {
    if (!hash) return;
    setTx(null); setError(null);
    fetch(`${base}/transactions/${hash}`).then((response) => {
      if (!response.ok) throw new Error('Transaction not found');
      return response.json() as Promise<HorizonTransaction>;
    }).then(setTx).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Unable to load transaction'));
  }, [base, hash]);

  if (!hash) return null;
  return <aside className="fixed inset-y-0 right-0 z-50 w-full max-w-[300px] overflow-y-auto border-l border-border bg-card p-5 shadow-2xl" role="dialog" aria-label="Stellar transaction details">
    <div className="flex items-center justify-between"><h2 className="font-semibold">Transaction details</h2><button type="button" onClick={onClose} className="text-muted hover:text-foreground" aria-label="Close">×</button></div>
    <p className="mt-3 break-all font-mono text-xs text-muted">{hash}</p>
    {!tx && !error ? <div className="mt-5 space-y-3"><Skeleton height="1rem" /><Skeleton height="4rem" /><Skeleton height="4rem" /></div> : error ? <p className="mt-5 text-sm text-danger">{error}</p> : <>
      <dl className="mt-5 space-y-3 text-sm"><div><dt className="text-muted">Status</dt><dd className={tx!.successful ? 'text-success' : 'text-danger'}>{tx!.successful ? 'Successful' : 'Failed'}</dd></div><div><dt className="text-muted">Ledger</dt><dd className="font-mono">{tx!.ledger}</dd></div><div><dt className="text-muted">Timestamp</dt><dd>{new Date(tx!.created_at).toLocaleString()}</dd></div><div><dt className="text-muted">Fee</dt><dd className="font-mono">{tx!.fee_charged} stroops ({(Number(tx!.fee_charged) / 1e7).toFixed(7)} XLM)</dd></div><div><dt className="text-muted">Memo</dt><dd>{tx!.memo || '—'}</dd></div><div><dt className="text-muted">Operations</dt><dd>{tx!.operations?.length ?? 0}</dd></div></dl>
      <div className="mt-5 space-y-3">{tx!.operations?.map((op, index) => <div key={index} className="rounded border border-border p-3 text-xs"><p className="font-medium">{op.type}</p>{op.amount ? <p className="mt-1 font-mono">{op.amount} {op.asset_code || 'XLM'}</p> : null}<p className="mt-1 break-all text-muted">{op.from || op.source_account || ''}{op.to ? ` → ${op.to}` : ''}</p></div>)}</div>
    </>}
    <a className="mt-6 inline-block text-sm text-accent hover:underline" href={`${base.replace('horizon', 'stellar.expert/explorer')}/tx/${hash}`} target="_blank" rel="noreferrer">Open in Stellar Expert ↗</a>
  </aside>;
}
