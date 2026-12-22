'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { clearSession, getUser, type AuthUser } from '@/lib/auth';

type Command = { name: string; run: () => void };
export function CommandRegistryProvider({ children }: { children: React.ReactNode }) { return <>{children}</>; }

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [user, setUser] = useState<AuthUser | null>(null);
  useEffect(() => { setUser(getUser()); }, [open]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setOpen(true); setQuery(''); setSelected(0); }
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown); return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const scrollTo = (id: string) => { setOpen(false); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }); };
  const commands = useMemo<Command[]>(() => user?.role === 'surety_admin' ? [
    { name: 'View Portfolio', run: () => router.push('/surety') }, { name: 'Search Importers', run: () => router.push('/surety?q=') }, { name: 'Export Portfolio Events', run: () => router.push('/surety') }, { name: 'Open Settings', run: () => router.push('/settings') },
    { name: 'Sign Out', run: () => { clearSession(); router.push('/login'); } },
  ] : [
    { name: 'Deposit Collateral', run: () => scrollTo('tariff') }, { name: 'Deposit Reserve', run: () => scrollTo('tariff') }, { name: 'Update Tariff Exposure', run: () => scrollTo('tariff') }, { name: 'Auto Top-Up', run: () => scrollTo('deposit') }, { name: 'Withdraw Excess', run: () => scrollTo('deposit') }, { name: 'View Events', run: () => scrollTo('events') }, { name: 'Open Settings', run: () => router.push('/settings') }, { name: 'Sign Out', run: () => { clearSession(); router.push('/login'); } },
  ], [router, user]);
  const filtered = commands.filter((command) => command.name.toLowerCase().includes(query.toLowerCase()));
  if (!open) return null;
  return <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-[15vh]" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}><div className="w-full max-w-lg overflow-hidden rounded-lg border border-border bg-card shadow-2xl" role="dialog" aria-label="Command palette"><input autoFocus value={query} onChange={(event) => { setQuery(event.target.value); setSelected(0); }} onKeyDown={(event) => { if (event.key === 'ArrowDown') { event.preventDefault(); setSelected((value) => Math.min(value + 1, filtered.length - 1)); } if (event.key === 'ArrowUp') { event.preventDefault(); setSelected((value) => Math.max(value - 1, 0)); } if (event.key === 'Enter' && filtered[selected]) { filtered[selected].run(); } }} placeholder="Search commands…" className="w-full border-b border-border bg-background px-4 py-3 text-sm focus:outline-none" />{filtered.map((command, index) => <button type="button" key={command.name} onClick={command.run} className={`block w-full px-4 py-3 text-left text-sm ${index === selected ? 'bg-accent/15 text-accent' : 'hover:bg-background'}`}>{command.name}</button>)}{filtered.length === 0 ? <p className="p-4 text-sm text-muted">No commands found.</p> : null}</div></div>;
}
