'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Nav } from '@/components/Nav';
import { api, ApiError, type Importer, type ImporterDetail, type ImporterMetrics, stroopsToXlm } from '@/lib/api';
import { getUser, isAuthenticated } from '@/lib/auth';
import { NpsTrendWidget } from '@/components/NpsTrendWidget';
import { PortfolioSummary } from '@/components/PortfolioSummary';
import { ReportTemplateEditor } from '@/components/ReportTemplateEditor';
import { CoSuretyExposureWidget } from '@/components/CoSuretyExposureWidget';
import { BrandingEditor } from '@/components/BrandingEditor';
import { ConfirmationModal } from '@/components/ConfirmationModal';
import { useToast } from '@/components/ToastProvider';

export default function SuretyDashboard() {
  const router = useRouter();
  const [importers, setImporters] = useState<Importer[] | null>(null);
  const [details, setDetails] = useState<ImporterDetail[]>([]);
  const [metrics, setMetrics] = useState<ImporterMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [metricsError, setMetricsError] = useState(false);
  const [signupUrl, setSignupUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmTopUp, setConfirmTopUp] = useState(false);
  const [bulkEvents, setBulkEvents] = useState<Array<Importer & { event: string; createdAt: string }>>([]);
  const toast = useToast();

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setSignupUrl(`${window.location.origin}/signup`);
    }
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(signupUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy signup link', err);
    }
  };

  useEffect(() => {
    if (!isAuthenticated()) {
      router.replace('/login');
      return;
    }
    const user = getUser();
    if (user?.role !== 'surety_admin') {
      router.replace('/app');
      return;
    }
    refresh();
  }, [router]);

  async function refresh() {
    try {
      const r = await api.listImporters();
      setImporters(r.importers);
      const loaded = (r.importers as Array<Importer & { onChainAccount?: ImporterDetail['onChainAccount'] | null }>).map((imp) => ({
        importer: imp,
        onChainAccount: imp.onChainAccount || {
          bondId: String(imp.bondId),
          collateralBalance: '0',
          requiredCollateral: '0',
          reserveBalance: '0',
          yieldAccrued: '0',
          isClawbacked: false,
        },
      })) as ImporterDetail[];
      setDetails(loaded);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
    // #251: served from importer_metrics_mv — failures here shouldn't block
    // the (more important) importer list from rendering.
    try {
      const s = await api.getStats();
      setMetrics(s.metrics);
      setMetricsError(false);
    } catch (e) {
      console.error('failed to load dashboard stats', e);
      setMetricsError(true);
    }
  }

  const visible = importers ?? [];
  const allSelected = visible.length > 0 && visible.every((imp) => selected.has(imp.id));
  const toggle = (id: string) => setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const selectAll = () => setSelected(allSelected ? new Set() : new Set(visible.map((imp) => imp.id)));
  async function topUpAll() {
    const results = await Promise.allSettled([...selected].map((id) => api.autoTopUp(id)));
    const ok = results.filter((result) => result.status === 'fulfilled').length;
    toast.success('Bulk top-up complete', `${ok}/${results.length} importers succeeded.`);
    setConfirmTopUp(false); setSelected(new Set());
  }
  async function exportEvents() {
    const rows = await Promise.all([...selected].map(async (id) => { const importer = visible.find((item) => item.id === id)!; const page = await api.getImporterEventsCursor(id, null, 50); return page.data.map((event) => [importer.id, event.kind, event.amount ?? '', event.txHash, event.createdAt].join(',')); }));
    const csv = ['importer_id,kind,amount,tx_hash,created_at', ...rows.flat()].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); const link = document.createElement('a'); link.href = url; link.download = 'tariffshield-events.csv'; link.click(); URL.revokeObjectURL(url); toast.success('Events exported', `${selected.size} importers included.`);
  }
  async function viewEvents() {
    const rows = await Promise.all([...selected].map(async (id) => { const importer = visible.find((item) => item.id === id)!; const page = await api.getImporterEventsCursor(id, null, 50); return page.data.map((event) => ({ ...importer, event: `${event.kind} · ${event.txHash.slice(0, 8)}…`, createdAt: event.createdAt })); }));
    setBulkEvents(rows.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }

  return (
    <>
      <Nav />
      <main className="max-w-5xl mx-auto px-6 py-10">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Surety portfolio</h1>
            <p className="mt-1 text-sm text-muted">
              Bonded importers + emergency clawback. All actions execute on Stellar testnet.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/surety/disputes"
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted/20"
            >
              <svg
                className="w-4 h-4 text-muted"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"
                />
              </svg>
              Disputes
            </Link>
            <Link
              href="/surety/audit-log"
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted/20"
            >
              <svg
                className="w-4 h-4 text-muted"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                />
              </svg>
              Surety Audit Log
            </Link>
          </div>
        </div>

        {importers ? <PortfolioSummary details={details} /> : null}

        {importers === null ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-4 animate-pulse">
            {[...Array(4)].map((_, i) => (
              <div key={i} className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
                <div className="h-3 w-20 rounded bg-[var(--border)]" />
                <div className="mt-2 h-6 w-24 rounded bg-[var(--border)]" />
              </div>
            ))}
          </div>
        ) : metrics ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-4">
            <MetricTile label="Total importers" value={String(metrics.totalImporters)} />
            <MetricTile
              label="Total bond value"
              value={`${stroopsToXlm(metrics.totalBondValue)} XLM`}
            />
            <MetricTile label="Avg. balance" value={`${stroopsToXlm(metrics.avgBalance)} XLM`} />
            <MetricTile label="Compliance rate" value={`${metrics.complianceRate}%`} />
          </div>
        ) : metricsError ? (
          <p className="mt-6 rounded-md border border-[var(--warning)]/30 bg-[var(--warning)]/10 px-3 py-2 text-sm text-[var(--warning)]">
            Metrics unavailable. Portfolio totals couldn&apos;t be loaded — the importer list below
            is unaffected.
          </p>
        ) : null}

        {error ? (
          <p className="mt-4 rounded border border-danger bg-danger/10 px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}

        <div className="mt-8">
          {importers === null ? (
            <div className="divide-y divide-border rounded-lg border border-border bg-card animate-pulse">
              {[...Array(3)].map((_, i) => (
                <div key={i} className="flex items-center justify-between gap-4 px-4 py-4">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="h-4 w-40 rounded bg-border" />
                    <div className="h-3 w-56 rounded bg-border" />
                    <div className="h-3 w-72 rounded bg-border" />
                  </div>
                  <div className="h-4 w-12 rounded bg-border" />
                </div>
              ))}
            </div>
          ) : importers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-10 text-center">
              <p className="text-sm text-muted">No bonded importers yet.</p>
              <p className="mt-2 text-xs text-muted">
                Importers register themselves via the importer dashboard. Share signup link with
                your book.
              </p>
              {signupUrl && (
                <div className="mt-4 flex items-center justify-center gap-2 max-w-md mx-auto rounded-md border border-border bg-card p-2 text-xs">
                  <span className="truncate font-mono text-muted select-all">{signupUrl}</span>
                  <button
                    onClick={handleCopy}
                    className="shrink-0 rounded bg-accent px-2.5 py-1.5 text-accent-foreground font-semibold hover:opacity-90 transition-opacity"
                  >
                    {copied ? 'Copied!' : 'Copy link'}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div>
            <div className="mb-2 flex items-center gap-2 text-sm"><input type="checkbox" aria-label="Select all importers" checked={allSelected} onChange={selectAll} /><span>Select all visible importers</span></div>
            <ul className="divide-y divide-border rounded-lg border border-border bg-card">
              {importers.map((imp) => (
                <li key={imp.id}>
                  <div className="flex items-center gap-3 px-4 py-3 hover:bg-background"><input type="checkbox" aria-label={`Select ${imp.legalName}`} checked={selected.has(imp.id)} onChange={() => toggle(imp.id)} /><Link
                    href={`/surety/${imp.id}`}
                    onMouseEnter={() => api.prefetchImporter(imp.id)}
                    className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-background"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{imp.legalName}</p>
                      <p className="text-xs text-muted">
                        Bond <span className="font-mono">{imp.bondId}</span> · {imp.email}
                      </p>
                      <p className="text-xs text-muted font-mono break-all">{imp.stellarAddress}</p>
                    </div>
                    <span className="text-xs text-accent">manage →</span>
                  </Link></div>
                </li>
              ))}
            </ul>
            </div>
          )}
        </div>

        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <NpsTrendWidget />
          <ReportTemplateEditor />
          <BrandingEditor />
        </div>
        <CoSuretyExposureWidget />
      </main>
      {selected.size > 0 ? <div className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-3 shadow-xl"><span className="mr-2 text-sm font-medium">{selected.size} selected</span><button type="button" onClick={() => setConfirmTopUp(true)} className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground">Top-Up All</button><button type="button" onClick={() => void exportEvents()} className="rounded border border-border px-3 py-1.5 text-sm">Export Events</button><button type="button" onClick={() => void viewEvents()} className="rounded border border-border px-3 py-1.5 text-sm">View All Events</button><button type="button" onClick={() => setSelected(new Set())} className="text-sm text-muted hover:text-foreground">Clear</button></div> : null}
      {confirmTopUp ? <ConfirmationModal title="Confirm Top-Up All" description={`Attempt auto-top-up for ${selected.size} selected importers.`} confirmLabel="Top-Up All" onCancel={() => setConfirmTopUp(false)} onConfirm={topUpAll} /> : null}
      {bulkEvents.length > 0 ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"><div className="max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-border bg-card p-5"><div className="flex justify-between"><h2 className="font-semibold">Combined event timeline</h2><button type="button" onClick={() => setBulkEvents([])} className="text-muted">×</button></div><ul className="mt-4 divide-y divide-border">{bulkEvents.map((event, index) => <li key={`${event.id}-${index}`} className="py-2 text-sm"><span className="font-medium">{event.legalName}</span> · {event.event}<span className="ml-2 text-xs text-muted">{new Date(event.createdAt).toLocaleString()}</span></li>)}</ul></div></div> : null}
    </>
  );
}

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 text-xl font-semibold">{value}</p>
    </div>
  );
}
