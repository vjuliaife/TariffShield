'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

type ToastKind = 'success' | 'error' | 'warning' | 'info';

type ToastInput = {
  title: string;
  description?: string;
  durationMs?: number;
};

type ToastItem = ToastInput & {
  id: string;
  kind: ToastKind;
  durationMs: number;
};

type ToastContextValue = {
  toast: {
    success: (title: string, description?: string) => void;
    error: (title: string, description?: string) => void;
    warning: (title: string, description?: string) => void;
    info: (title: string, description?: string) => void;
  };
};

const ToastContext = createContext<ToastContextValue | null>(null);

function kindStyles(kind: ToastKind) {
  switch (kind) {
    case 'success':
      return { border: 'border-l-[var(--success)]', icon: '✓', role: 'status' as const, live: 'polite' as const };
    case 'error':
      return { border: 'border-l-[var(--danger)]', icon: '!', role: 'alert' as const, live: 'assertive' as const };
    case 'warning':
      return { border: 'border-l-[var(--accent)]', icon: '!', role: 'alert' as const, live: 'assertive' as const };
    case 'info':
    default:
      return { border: 'border-l-[var(--muted)]', icon: 'i', role: 'status' as const, live: 'polite' as const };
  }
}

function ToastCard({
  item,
  onClose,
}: {
  item: ToastItem;
  onClose: (id: string) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [remaining, setRemaining] = useState(item.durationMs);
  const startedAt = useRef<number>(Date.now());
  const remainingRef = useRef(item.durationMs);

  useEffect(() => {
    remainingRef.current = remaining;
  }, [remaining]);

  useEffect(() => {
    if (hovered) return;
    startedAt.current = Date.now();
    const id = window.setInterval(() => {
      const elapsed = Date.now() - startedAt.current;
      const next = Math.max(0, remainingRef.current - elapsed);
      setRemaining(next);
      if (next === 0) {
        window.clearInterval(id);
        onClose(item.id);
      }
    }, 50);
    return () => {
      window.clearInterval(id);
      const elapsed = Date.now() - startedAt.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    };
  }, [hovered, item.id, onClose]);

  const styles = kindStyles(item.kind);
  const pct = item.durationMs > 0 ? (remaining / item.durationMs) * 100 : 0;

  return (
    <div
      role={styles.role}
      aria-live={styles.live}
      aria-atomic="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`pointer-events-auto w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-md border border-[var(--border)] border-l-4 ${styles.border} bg-[var(--card)] text-[var(--foreground)] shadow-lg`}
      style={{ animation: 'toast-in 180ms ease-out' }}
    >
      <div className="flex items-start gap-3 p-3">
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[11px] font-bold"
        >
          {styles.icon}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{item.title}</p>
          {item.description ? <p className="mt-1 text-xs text-[var(--muted)]">{item.description}</p> : null}
        </div>
        <button
          type="button"
          aria-label="Dismiss notification"
          onClick={() => onClose(item.id)}
          className="shrink-0 rounded px-1 text-[var(--muted)] hover:text-[var(--foreground)]"
        >
          ×
        </button>
      </div>
      <div className="h-1 w-full bg-[var(--border)]/40" aria-hidden="true">
        <div className="h-full bg-current opacity-50" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const remove = useCallback((id: string) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((kind: ToastKind, title: string, description?: string) => {
    const durationMs = kind === 'success' || kind === 'info' ? 5000 : 8000;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setItems((prev) => {
      const next = [...prev, { id, kind, title, description, durationMs }];
      return next.length > 5 ? next.slice(next.length - 5) : next;
    });
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({
      toast: {
        success: (title, description) => push('success', title, description),
        error: (title, description) => push('error', title, description),
        warning: (title, description) => push('warning', title, description),
        info: (title, description) => push('info', title, description),
      },
    }),
    [push]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-label="Notifications"
        className="pointer-events-none fixed bottom-4 right-4 z-[100] flex max-w-[calc(100vw-2rem)] flex-col gap-2"
      >
        {items.map((item) => (
          <ToastCard key={item.id} item={item} onClose={remove} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
