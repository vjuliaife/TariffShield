'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { Nav } from '@/components/Nav';
import { api, ApiError, type Importer, type ImporterDetail, type ImporterMetrics, stroopsToXlm } from '@/lib/api';
import { getUser, isAuthenticated } from '@/lib/auth';
import { NpsTrendWidget } from '@/components/NpsTrendWidget';
import { PortfolioSummary } from '@/components/PortfolioSummary';
import { ReportTemplateEditor } from '@/components/ReportTemplateEditor';
import { CoSuretyExposureWidget } from '@/components/CoSuretyExposureWidget';
import { BrandingEditor } from '@/components/BrandingEditor';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';

export default function SuretyDashboard() {
  const router = useRouter();
  const [importers, setImporters] = useState<Importer[] | null>(null);
  const [details, setDetails] = useState<ImporterDetail[]>([]);
  const [metrics, setMetrics] = useState<ImporterMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [metricsError, setMetricsError] = useState(false);
  const [signupUrl, setSignupUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [shortfallOnly, setShortfallOnly] = useState(false);
  const [sort, setSort] = useState<'name' | 'bond'>('name');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setSignupUrl(`${window.location.origin}/signup`);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim().toLowerCase()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (debouncedSearch) params.set('q', debouncedSearch); else params.delete('q');
    if (shortfallOnly) params.set('shortfall', '1'); else params.delete('shortfall');
    if (sort !== 'name') params.set('sort', sort); else params.delete('sort');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, [debouncedSearch, shortfallOnly, sort]);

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

  const visibleImporters = useMemo(() => {
    if (!importers) return [];
    const matches = importers.filter((imp) => {
      const haystack = `${imp.legalName} ${imp.ein ?? ''} ${imp.bondId} ${imp.stellarAddress}`.toLowerCase();
      return (!debouncedSearch || haystack.includes(debouncedSearch)) && !shortfallOnly;
    });
    return [...matches].sort((a, b) => sort === 'bond' ? String(a.bondId).localeCompare(String(b.bondId)) : a.legalName.localeCompare(b.legalName));
  }, [importers, debouncedSearch, shortfallOnly, sort]);

  const clearFilters = () => { setSearch(''); setShortfallOnly(false); setSort('name'); };

  return (
    <>
      <Nav />
      <main id="main-content" className="max-w-5xl mx-auto px-6 py-10">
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
              {[...Array(8)].map((_, i) => (
                <div key={i} className="flex items-center justify-between gap-4 px-4 py-4">
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton width="10rem" height="1rem" className="rounded" />
                    <Skeleton width="14rem" height="0.75rem" className="rounded" />
                    <Skeleton width="18rem" height="0.75rem" className="rounded" />
                  </div>
                  <Skeleton width="3rem" height="1rem" className="rounded" />
                </div>
              ))}
            </div>
          ) : importers.length === 0 ? (
            <EmptyState title="No bonded importers yet" description="Importers register themselves via the importer dashboard. Share the signup link with your book.">
              {signupUrl ? (
                <div className="flex items-center gap-2 max-w-md rounded-md border border-border bg-card p-2 text-xs">
                  <span className="truncate font-mono text-muted select-all">{signupUrl}</span>
                  <button onClick={handleCopy} className="shrink-0 rounded bg-accent px-2.5 py-1.5 text-accent-foreground font-semibold">{copied ? 'Copied!' : 'Copy link'}</button>
                </div>
              ) : null}
            </EmptyState>
          ) : (
            <>
              <div className="mb-4 rounded-lg border border-border bg-card p-4">
                <div className="flex flex-col gap-3 sm:flex-row">
                  <label className="flex-1"><span className="sr-only">Search importers</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, EIN, bond, or Stellar address" className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:border-accent focus:outline-none" /></label>
                  <button type="button" onClick={() => setShowFilters((value) => !value)} className="rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-background">{showFilters ? 'Hide filters' : 'Filters'}</button>
                </div>
                {showFilters ? <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-border pt-3 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={shortfallOnly} onChange={(e) => setShortfallOnly(e.target.checked)} /> Shortfall only</label><label className="flex items-center gap-2">Sort <select value={sort} onChange={(e) => setSort(e.target.value as 'name' | 'bond')} className="rounded border border-border bg-background px-2 py-1"><option value="name">Name</option><option value="bond">Bond ID</option></select></label><button type="button" onClick={clearFilters} className="text-accent hover:underline">Clear all</button></div> : null}
                {(debouncedSearch || shortfallOnly) ? <div className="mt-3 flex flex-wrap gap-2 text-xs"><span className="rounded-full bg-accent/10 px-2 py-1 text-accent">{debouncedSearch ? `Search: ${debouncedSearch}` : 'Shortfall only'}</span><button type="button" onClick={clearFilters} className="text-muted hover:text-foreground">Clear</button></div> : null}
              </div>
              {visibleImporters.length === 0 ? <EmptyState title="No importers match your filters" description="Try a different search or clear the active filters." action={<button type="button" onClick={clearFilters} className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-foreground">Clear filters</button>} /> : (
                <div className="overflow-x-auto rounded-lg border border-border bg-card">
                  <table className="w-full min-w-[42rem] text-left text-sm"><thead className="border-b border-border bg-background text-xs uppercase tracking-wide text-muted"><tr><th className="px-4 py-3"><button type="button" onClick={() => setSort('name')} className="hover:text-foreground">Importer ↕</button></th><th className="px-4 py-3"><button type="button" onClick={() => setSort('bond')} className="hover:text-foreground">Bond ID ↕</button></th><th className="px-4 py-3">Contact</th><th className="px-4 py-3" /></tr></thead><tbody className="divide-y divide-border">{visibleImporters.map((imp) => <tr key={imp.id} className="hover:bg-background"><td className="px-4 py-3"><Link href={`/surety/${imp.id}`} onMouseEnter={() => api.prefetchImporter(imp.id)} className="font-medium text-accent hover:underline">{imp.legalName}</Link><p className="text-xs text-muted font-mono break-all">{imp.stellarAddress}</p></td><td className="px-4 py-3 font-mono">{imp.bondId}</td><td className="px-4 py-3 text-muted">{imp.email ?? '—'}</td><td className="px-4 py-3 text-right"><Link href={`/surety/${imp.id}`} className="text-xs text-accent">manage →</Link></td></tr>)}</tbody></table>
                </div>
              )}
            </>
        </div>

        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <NpsTrendWidget />
          <ReportTemplateEditor />
          <BrandingEditor />
        </div>
        <CoSuretyExposureWidget />
      </main>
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
