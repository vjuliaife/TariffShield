'use client';
import { useEffect, useRef, useState } from 'react';
export function ConfirmationModal({ title, description, confirmLabel, onConfirm, onCancel }: { title: string; description: React.ReactNode; confirmLabel: string; onConfirm: () => void | Promise<void>; onCancel: () => void }) {
  const [ready, setReady] = useState(false); const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { button.current?.focus(); const timer = setTimeout(() => setReady(true), 2000); return () => clearTimeout(timer); }, []);
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" onKeyDown={(event) => { if (event.key === 'Escape') onCancel(); }}><div className="w-full max-w-md rounded-lg border border-border bg-card p-6 shadow-xl"><h2 className="text-lg font-semibold">{title}</h2><div className="mt-2 text-sm text-muted">{description}</div><div className="mt-6 flex justify-end gap-3"><button type="button" onClick={onCancel} className="rounded-md border border-border px-3 py-2 text-sm">Cancel</button><button ref={button} type="button" disabled={!ready} onClick={() => void onConfirm()} className="rounded-md bg-danger px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{ready ? confirmLabel : 'Confirm (wait 2s)'}</button></div></div></div>;
}
