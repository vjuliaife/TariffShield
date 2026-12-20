'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { formatApiError } from '@/lib/error-formatter';
import { useToast } from '@/components/ToastProvider';

type Notification = {
  id: string;
  kind: string;
  message: string;
  readAt: string | null;
  createdAt: string;
};

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const sec = Math.max(0, Math.floor(diff / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const d = Math.floor(hr / 24);
  return `${d}d ago`;
}

function iconForKind(kind: string): string {
  const k = kind.toLowerCase();
  if (k.includes('shortfall')) return '⚠';
  if (k.includes('clawback')) return '⛔';
  if (k.includes('deposit')) return '⬇';
  if (k.includes('yield')) return '📈';
  if (k.includes('tariff')) return '📊';
  if (k.includes('kyc')) return '🪪';
  if (k.includes('dispute')) return '⚖';
  return '•';
}

function titleForKind(kind: string): string {
  return kind
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function NotificationDrawer({
  open,
  onClose,
  onUnreadChange,
}: {
  open: boolean;
  onClose: () => void;
  onUnreadChange?: (n: number) => void;
}) {
  const [items, setItems] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const { toast } = useToast();

  async function load() {
    setLoading(true);
    try {
      const r = await api.getNotifications(null, 50);
      setItems(r.notifications || []);
      const unread = (r.notifications || []).filter((n) => !n.readAt).length;
      onUnreadChange?.(unread);
    } catch (e) {
      toast.error('Could not load notifications', formatApiError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    void load();
    const t = window.setInterval(() => void load(), 30000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const root = panelRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
      ).filter((el) => !el.hasAttribute('disabled'));
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);

  async function markAll() {
    setBusy(true);
    try {
      await api.markNotificationsRead();
      setItems((prev) => prev.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
      onUnreadChange?.(0);
      toast.success('All notifications marked as read');
    } catch (e) {
      toast.error('Could not mark notifications', formatApiError(e).userMessage);
    } finally {
      setBusy(false);
    }
  }

  async function markOne(id: string) {
    try {
      await api.markNotificationRead(id);
      setItems((prev) => {
        const next = prev.map((n) => (n.id === id ? { ...n, readAt: n.readAt ?? new Date().toISOString() } : n));
        onUnreadChange?.(next.filter((n) => !n.readAt).length);
        return next;
      });
    } catch (e) {
      toast.error('Could not update notification', formatApiError(e).userMessage);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black/40" aria-hidden="true" onClick={onClose} />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Notifications"
        className="absolute right-0 top-0 flex h-full w-[min(380px,100vw)] flex-col border-l border-[var(--border)] bg-[var(--card)] shadow-xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--foreground)]">Notifications</h2>
            <p className="text-xs text-[var(--muted)]">Platform alerts and account events</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={markAll}
              disabled={busy || items.every((n) => n.readAt)}
              className="rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--foreground)] hover:bg-[var(--background)] disabled:opacity-50"
            >
              Mark all as read
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              className="rounded-md border border-[var(--border)] px-2 py-1 text-sm text-[var(--muted)] hover:text-[var(--foreground)]"
            >
              ×
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {loading && items.length === 0 ? (
            <p className="p-4 text-sm text-[var(--muted)]">Loading notifications…</p>
          ) : items.length === 0 ? (
            <p className="p-4 text-sm text-[var(--muted)]">No notifications yet.</p>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {items.map((n) => {
                const unread = !n.readAt;
                return (
                  <li key={n.id} className={`px-4 py-3 ${unread ? 'bg-[var(--background)]/40' : ''}`}>
                    <div className="flex items-start gap-3">
                      <span
                        aria-hidden="true"
                        className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-sm"
                      >
                        {iconForKind(n.kind)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <p className={`text-sm ${unread ? 'font-semibold text-[var(--foreground)]' : 'font-medium text-[var(--muted)]'}`}>
                            {titleForKind(n.kind)}
                          </p>
                          <span className="shrink-0 text-[11px] text-[var(--muted)]">{relativeTime(n.createdAt)}</span>
                        </div>
                        <p className={`mt-1 text-xs ${unread ? 'text-[var(--foreground)]' : 'text-[var(--muted)]'}`}>
                          {n.message}
                        </p>
                        {unread ? (
                          <button
                            type="button"
                            onClick={() => void markOne(n.id)}
                            className="mt-2 text-[11px] font-medium text-[var(--accent)] hover:underline"
                          >
                            Mark as read
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
