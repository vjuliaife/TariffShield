'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, stroopsToXlm, type ContractEvent } from '@/lib/api';
import { EmptyState } from '@/components/EmptyState';
import { formatApiError, type FormattedError } from '@/lib/error-formatter';

type FilterKey = 'all' | 'deposit' | 'withdraw' | 'yield_accrued' | 'tariff_update' | 'clawback';

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'deposit', label: 'Deposits' },
  { key: 'withdraw', label: 'Withdrawals' },
  { key: 'yield_accrued', label: 'Yield' },
  { key: 'tariff_update', label: 'Tariff' },
  { key: 'clawback', label: 'Clawback' },
];

function normalizeKind(kind: string): FilterKey | 'other' {
  const k = kind.toLowerCase();
  if (k.includes('clawback')) return 'clawback';
  if (k.includes('yield')) return 'yield_accrued';
  if (k.includes('tariff') || k.includes('required')) return 'tariff_update';
  if (k.includes('withdraw')) return 'withdraw';
  if (k.includes('deposit') || k.includes('topup') || k.includes('top_up')) return 'deposit';
  return 'other';
}

function colorFor(kind: FilterKey | 'other'): string {
  switch (kind) {
    case 'deposit':
      return 'var(--success)';
    case 'withdraw':
      return 'var(--accent)';
    case 'yield_accrued':
      return '#3b82f6';
    case 'tariff_update':
      return '#8b5cf6';
    case 'clawback':
      return 'var(--danger)';
    default:
      return 'var(--muted)';
  }
}

function labelFor(kind: FilterKey | 'other'): string {
  switch (kind) {
    case 'deposit':
      return 'Deposit';
    case 'withdraw':
      return 'Withdrawal';
    case 'yield_accrued':
      return 'Yield accrued';
    case 'tariff_update':
      return 'Tariff update';
    case 'clawback':
      return 'Clawback';
    default:
      return 'Event';
  }
}

function bucketFor(kind: string): string {
  const k = kind.toLowerCase();
  if (k.includes('reserve')) return 'reserve';
  if (k.includes('collateral')) return 'collateral';
  // Heuristic: deposits/topups/withdrawals in this app are often collateral unless marked reserve.
  if (k.includes('deposit') || k.includes('withdraw') || k.includes('topup') || k.includes('top_up')) return 'collateral';
  return '—';
}

function Icon({ kind }: { kind: FilterKey | 'other' }) {
  const common = { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': true as const };
  if (kind === 'deposit') return <svg {...common}><path d="M12 5v14M5 12h14" /></svg>;
  if (kind === 'withdraw') return <svg {...common}><path d="M5 12h14" /></svg>;
  if (kind === 'yield_accrued') return <svg {...common}><path d="M4 17l6-6 4 4 6-8" /><path d="M14 7h6v6" /></svg>;
  if (kind === 'tariff_update') return <svg {...common}><path d="M4 7h16M4 12h16M4 17h10" /></svg>;
  if (kind === 'clawback') return <svg {...common}><path d="M12 8v5l3 2" /><circle cx="12" cy="12" r="8" /></svg>;
  return <svg {...common}><circle cx="12" cy="12" r="7" /></svg>;
}

function formatDateHeader(date: Date): string {
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

export function TransactionTimeline({ importerId, onEventsChange }: { importerId: string; onEventsChange?: (events: ContractEvent[]) => void }) {
  const [events, setEvents] = useState<ContractEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<FormattedError | string | null>(null);
  const [selected, setSelected] = useState<Set<FilterKey>>(new Set(['all']));
  const seenIds = useRef<Set<string>>(new Set());

  const loadMore = useCallback(async () => {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const page = await api.getImporterEventsCursor(importerId, cursor, 20);
      const fresh = page.data.filter((e) => !seenIds.current.has(e.id));
      for (const e of fresh) seenIds.current.add(e.id);
      setEvents((prev) => [...prev, ...fresh]);
      setCursor(page.nextCursor);
      setHasMore(page.nextCursor !== null);
    } catch (e) {
      setError(formatApiError(e));
    } finally {
      setLoading(false);
    }
  }, [importerId, cursor, loading]);

  useEffect(() => {
    // initial load
    void loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [importerId]);

  useEffect(() => {
    onEventsChange?.(events);
  }, [events, onEventsChange]);

  function toggleFilter(key: FilterKey) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (key === 'all') return new Set(['all']);
      next.delete('all');
      if (next.has(key)) next.delete(key);
      else next.add(key);
      if (next.size === 0) return new Set(['all']);
      return next;
    });
  }

  const filtered = useMemo(() => {
    if (selected.has('all')) return events;
    return events.filter((e) => selected.has(normalizeKind(e.kind) as FilterKey));
  }, [events, selected]);

  const groups = useMemo(() => {
    const map = new Map<string, { label: string; items: ContractEvent[] }>();
    for (const e of filtered) {
      const d = new Date(e.createdAt);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      if (!map.has(key)) map.set(key, { label: formatDateHeader(d), items: [] });
      map.get(key)!.items.push(e);
    }
    return Array.from(map.values());
  }, [filtered]);

  return (
    <div>
      <div className="flex flex-wrap gap-2" aria-label="Filter transaction history">
        {FILTERS.map((f) => {
          const active = selected.has(f.key);
          return (
            <button
              key={f.key}
              type="button"
              aria-pressed={active}
              onClick={() => toggleFilter(f.key)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--foreground)]'
                  : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--foreground)]'
              }`}
            >
              {f.label}
            </button>
          );
        })}
      </div>

      {groups.length === 0 && !loading ? (
        <div className="mt-4">
          <EmptyState
            title="No matching transactions"
            description="No transactions match the selected filters. Try a different filter or check back after new bond activity."
          />
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {groups.map((group) => (
            <section key={group.label}>
              <div className="sticky top-0 z-10 bg-[var(--background)]/95 py-1 backdrop-blur">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{group.label}</h3>
              </div>
              <ul className="mt-2 space-y-0 border-l-2 border-[var(--border)] pl-4">
                {group.items.map((e) => {
                  const nk = normalizeKind(e.kind);
                  const color = colorFor(nk);
                  const amount = e.amount && e.amount !== '0' ? `${stroopsToXlm(e.amount)} XLM` : '—';
                  const explorerHref = e.txUrl || `https://stellar.expert/explorer/testnet/tx/${e.txHash}`;
                  return (
                    <li key={e.id} className="relative pb-4 last:pb-0">
                      <span
                        className="absolute -left-[25px] mt-1 flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--card)]"
                        style={{ color }}
                      >
                        <Icon kind={nk} />
                      </span>
                      <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium" style={{ color }}>{labelFor(nk)}</p>
                            <p className="mt-0.5 text-xs text-[var(--muted)]">{new Date(e.createdAt).toLocaleString()}</p>
                          </div>
                          <p className="text-sm font-mono text-[var(--foreground)]">{amount}</p>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
                          <span>Bucket: <span className="font-mono text-[var(--foreground)]">{bucketFor(e.kind)}</span></span>
                          <a
                            href={explorerHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-mono text-[var(--accent)] hover:underline"
                            aria-label={`View transaction ${e.txHash} on Stellar Explorer`}
                          >
                            {e.txHash.slice(0, 8)}…
                          </a>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      {error ? (
        <p className="mt-3 text-sm text-[var(--danger)]" role="alert">
          Could not load transactions: {formatApiError(error).userMessage}
        </p>
      ) : null}

      <div className="mt-4">
        {hasMore ? (
          <button
            type="button"
            onClick={() => void loadMore()}
            disabled={loading}
            className="rounded-md border border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--foreground)] hover:bg-[var(--card)] disabled:opacity-50"
          >
            {loading ? 'Loading…' : 'Load more'}
          </button>
        ) : events.length > 0 ? (
          <p className="text-xs text-[var(--muted)]">All transactions loaded.</p>
        ) : null}
      </div>
    </div>
  );
}
