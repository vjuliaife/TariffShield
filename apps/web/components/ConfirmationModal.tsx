'use client';

import { useEffect, useRef, useState } from 'react';

export function ConfirmationModal({
  title,
  description,
  confirmLabel,
  confirmVariant,
  onConfirm,
  onCancel,
  error,
}: {
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  confirmVariant: 'danger' | 'warning';
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  error?: string | null;
}) {
  const [coolingDown, setCoolingDown] = useState(true);
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    firstRef.current?.focus();
    const timer = window.setTimeout(() => setCoolingDown(false), 2000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return onCancel();
      if (event.key === 'Tab') {
        event.preventDefault();
        firstRef.current?.focus();
      }
      if (event.key === 'Enter' && !coolingDown && !busy) void confirm();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  async function confirm() {
    setBusy(true);
    try {
      await onConfirm();
    } catch {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="confirmation-title" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <div className="w-full max-w-md rounded-lg border border-border bg-card p-6 shadow-xl">
        <h2 id="confirmation-title" className="text-lg font-semibold">{title}</h2>
        <div className="mt-2 text-sm text-muted">{description}</div>
        {error ? <p className="mt-4 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger" role="alert">{error}</p> : null}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={onCancel} className="rounded-md border border-border px-3 py-2 text-sm hover:bg-background">Cancel</button>
          <button ref={firstRef} type="button" onClick={() => void confirm()} disabled={coolingDown || busy} className={`rounded-md px-3 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50 ${confirmVariant === 'danger' ? 'bg-danger' : 'bg-warning'}`}>
            {busy ? 'Working…' : coolingDown ? 'Confirm (wait 2s)' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
