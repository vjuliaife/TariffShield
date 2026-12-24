'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { clearSession, getUser, type AuthUser } from '@/lib/auth';
import { useBranding } from '@/lib/branding';
import { api } from '@/lib/api';
import { NotificationDrawer } from '@/components/NotificationDrawer';

export function Nav() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const branding = useBranding();
  const network =
    (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_STELLAR_NETWORK) || 'testnet';

  const [isChangelogOpen, setIsChangelogOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [changelogEntries, setChangelogEntries] = useState<
    Array<{ id: string; title: string; content: string; date: string; read: boolean }>
  >([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  const refreshUnread = useCallback(async () => {
    try {
      const r = await api.getUnreadNotificationCount();
      setUnreadCount(r.unreadCount || 0);
    } catch {
      // keep existing count on transient failures
    }
  }, []);

  useEffect(() => {
    const u = getUser();
    setUser(u);
    fetchChangelog();
    if (u) void refreshUnread();
  }, [refreshUnread]);

  useEffect(() => {
    if (!user) return;
    const base = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002').replace(/\/$/, '');
    const token = typeof window !== 'undefined' ? window.localStorage.getItem('tariffshield_token') : null;
    let es: EventSource | null = null;
    let poll: number | null = null;
    const startPoll = () => {
      if (poll) return;
      poll = window.setInterval(() => { void refreshUnread(); }, 30000);
    };
    const stopPoll = () => { if (poll) { window.clearInterval(poll); poll = null; } };
    try {
      if (typeof EventSource !== 'undefined' && token) {
        es = new EventSource(`${base}/notifications/stream?token=${encodeURIComponent(token)}`);
        es.onmessage = (msg) => {
          try {
            const data = JSON.parse(msg.data);
            if (typeof data?.unreadCount === 'number') setUnreadCount(data.unreadCount);
          } catch {
            // ignore
          }
        };
        es.onerror = () => {
          try { es?.close(); } catch {}
          es = null;
          startPoll();
        };
      } else {
        startPoll();
      }
    } catch {
      startPoll();
    }
    return () => {
      stopPoll();
      try { es?.close(); } catch {}
    };
  }, [user, refreshUnread]);

  async function fetchChangelog() {
    try {
      const res = await fetch('/api/v1/changelog');
      if (res.ok) {
        const data = await res.json();
        setChangelogEntries(data.entries || []);
      }
    } catch {
      // Graceful fallback for offline / stub environment
    }
  }

  async function markAsRead(id: string) {
    try {
      await fetch(`/api/v1/changelog/${id}/read`, { method: 'POST' });
      setChangelogEntries((prev) => prev.map((e) => (e.id === id ? { ...e, read: true } : e)));
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch {
      // Ignore network errors
    }
  }

  function logout() {
    clearSession();
    router.push('/');
  }

  return (
    <>
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <nav className="border-b border-[var(--border)] bg-[var(--card)]">
        <div className="max-w-6xl mx-auto flex items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <Link
              href={user ? (user.role === 'surety_admin' ? '/surety' : '/app') : '/'}
              className="flex items-center gap-2 text-lg font-semibold tracking-tight text-[var(--foreground)]"
            >
              {branding.logoDataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- data URL, nothing to optimise
                <img
                  src={branding.logoDataUrl}
                  alt={`${branding.brandName} logo`}
                  className="h-7 w-auto max-w-[120px] object-contain"
                />
              ) : (
                <span className="text-[var(--accent)]">▲</span>
              )}
              <span>{branding.brandName}</span>
            </Link>
            <span
              className={`text-xs font-semibold px-2 py-1 rounded-full ${network === 'mainnet' ? 'bg-[var(--danger)]/20 text-[var(--danger)]' : 'bg-[var(--accent)]/20 text-[var(--accent)]'}`}
            >
              {network === 'mainnet' ? '🔴 Mainnet' : '🔵 Testnet'}
            </span>
          </div>
          <div className="flex items-center gap-4 text-sm">
            {user ? (
              <>
                <button
                  onClick={() => setIsChangelogOpen(true)}
                  className="relative p-2 text-[var(--foreground)] hover:text-[var(--accent)] rounded-md border border-[var(--border)]"
                  title="What's New / Release Notes"
                  aria-label="Release Notes"
                >
                  <span className="text-base">📢</span>
                </button>

                <button
                  onClick={() => setNotificationsOpen(true)}
                  className="relative p-2 text-[var(--foreground)] hover:text-[var(--accent)] rounded-md border border-[var(--border)]"
                  title="Notifications"
                  aria-label="Open notifications"
                  aria-haspopup="dialog"
                  aria-expanded={notificationsOpen}
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M14.25 18.5a2.25 2.25 0 01-4.5 0m9-1.5H5.25a1 1 0 01-.86-1.5l1.11-1.85V10a6.5 6.5 0 1113 0v3.65l1.11 1.85a1 1 0 01-.86 1.5z" />
                  </svg>
                  {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 flex min-w-4 h-4 items-center justify-center rounded-full bg-[var(--danger)] px-1 text-[10px] font-bold text-white">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </button>

                <div className="flex flex-col items-start leading-tight">
                  {user.role === 'importer' ? (
                    <Link href="/app" className="text-[var(--foreground)] hover:text-[var(--accent)]">
                      Bond dashboard
                    </Link>
                  ) : (
                    <Link href="/surety" className="text-[var(--foreground)] hover:text-[var(--accent)]">
                      Surety admin
                    </Link>
                  )}
                  <Link href="/app/settings" className="text-[var(--foreground)] hover:text-[var(--accent)]">
                    Settings
                  </Link>
                  <span className="text-[11px] text-[var(--muted)] sm:hidden max-w-[130px] truncate" title={user.email}>
                    {user.email}
                  </span>
                </div>
                <span className="hidden sm:inline text-[var(--muted)]">{user.email}</span>
                <button
                  onClick={logout}
                  className="rounded-md border border-[var(--border)] px-3 py-1.5 hover:bg-[var(--background)]"
                >
                  Log out
                </button>
              </>
            ) : (
              <>
                <Link href="/login" className="text-[var(--foreground)] hover:text-[var(--accent)]">
                  Log in
                </Link>
                <Link
                  href="/signup"
                  className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-[var(--accent-foreground)] hover:opacity-90 font-medium"
                >
                  Sign up
                </Link>
              </>
            )}
          </div>
        </div>
      </nav>

      <NotificationDrawer
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        onUnreadChange={(n) => setUnreadCount(n)}
      />

      {isChangelogOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-sm">
          <div className="w-full max-w-md bg-[var(--card)] h-full p-6 shadow-xl border-l border-[var(--border)] flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-[var(--border)]">
              <h2 className="text-lg font-bold text-[var(--foreground)]">Release Notes &amp; Updates</h2>
              <button
                onClick={() => setIsChangelogOpen(false)}
                className="text-[var(--muted)] hover:text-[var(--foreground)] text-xl font-bold px-2"
                aria-label="Close release notes"
              >
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-y-auto py-4 space-y-4">
              {changelogEntries.length === 0 ? (
                <p className="text-[var(--muted)] text-sm">No recent product updates.</p>
              ) : (
                changelogEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className={`p-4 rounded-lg border ${entry.read ? 'border-[var(--border)] bg-[var(--card)]' : 'border-[var(--accent)]/40 bg-[var(--accent)]/5'}`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <h3 className="font-semibold text-[var(--foreground)] text-sm">{entry.title}</h3>
                      <span className="text-xs text-[var(--muted)]">{entry.date}</span>
                    </div>
                    <div
                      className="text-xs text-[var(--muted)] space-y-2 prose prose-sm dark:prose-invert"
                      dangerouslySetInnerHTML={{ __html: entry.content }}
                    />
                    {!entry.read && (
                      <button
                        onClick={() => markAsRead(entry.id)}
                        className="mt-3 text-xs text-[var(--accent)] hover:underline font-medium"
                      >
                        Mark as read
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
