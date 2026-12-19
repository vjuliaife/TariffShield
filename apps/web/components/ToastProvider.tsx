'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

type Kind = 'success' | 'error' | 'warning' | 'info';
type Toast = { id: number; kind: Kind; title: string; description?: string; expiresAt: number };
type ToastApi = { [K in Kind]: (title: string, description?: string) => void };
const ToastContext = createContext<ToastApi | null>(null);
const colors: Record<Kind, string> = { success: 'border-success', error: 'border-danger', warning: 'border-warning', info: 'border-accent' };

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const add = useCallback((kind: Kind, title: string, description?: string) => setToasts((current) => [...current.slice(-4), { id: Date.now() + Math.random(), kind, title, description, expiresAt: Date.now() + (kind === 'error' || kind === 'warning' ? 8000 : 5000) }]), []);
  const api = useMemo(() => ({ success: (t: string, d?: string) => add('success', t, d), error: (t: string, d?: string) => add('error', t, d), warning: (t: string, d?: string) => add('warning', t, d), info: (t: string, d?: string) => add('info', t, d) }), [add]);
  return <ToastContext.Provider value={api}>{children}<div className="fixed bottom-4 right-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2" aria-label="Notifications">{toasts.map((toast) => <ToastItem key={toast.id} toast={toast} onClose={() => setToasts((current) => current.filter((item) => item.id !== toast.id))} />)}</div></ToastContext.Provider>;
}

function ToastItem({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const [remaining, setRemaining] = useState(toast.expiresAt - Date.now());
  useEffect(() => { const timer = window.setInterval(() => setRemaining(toast.expiresAt - Date.now()), 100); const end = window.setTimeout(onClose, Math.max(0, toast.expiresAt - Date.now())); return () => { clearInterval(timer); clearTimeout(end); }; }, [onClose, toast.expiresAt]);
  return <div className={`overflow-hidden rounded-md border-l-4 ${colors[toast.kind]} border border-border bg-card p-3 shadow-lg`} role={toast.kind === 'error' || toast.kind === 'warning' ? 'alert' : 'status'} aria-live="polite"><div className="flex items-start gap-2"><span aria-hidden="true">{toast.kind === 'success' ? '✓' : toast.kind === 'error' ? '!' : toast.kind === 'warning' ? '⚠' : 'i'}</span><div className="min-w-0 flex-1"><p className="text-sm font-semibold">{toast.title}</p>{toast.description ? <p className="mt-0.5 text-xs text-muted">{toast.description}</p> : null}</div><button type="button" onClick={onClose} className="text-muted hover:text-foreground" aria-label="Close notification">×</button></div><div className="mt-2 h-0.5 bg-border"><div className="h-full bg-accent transition-[width]" style={{ width: `${Math.max(0, Math.min(100, (remaining / (toast.kind === 'error' || toast.kind === 'warning' ? 8000 : 5000)) * 100))}%` }} /></div></div>;
}

export function useToast() { const value = useContext(ToastContext); if (!value) throw new Error('useToast must be used inside ToastProvider'); return value; }
