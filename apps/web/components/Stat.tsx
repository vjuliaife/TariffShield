'use client';

type Props = {
  label: string;
  value: string;
  hint?: string;
  accent?: 'success' | 'danger';
  converted?: string;
};

export function Stat({ label, value, hint, accent, converted }: Props) {
  const color =
    accent === 'success'
      ? 'text-[var(--success)]'
      : accent === 'danger'
        ? 'text-[var(--danger)]'
        : 'text-[var(--foreground)]';
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      <p className="text-xs uppercase tracking-wide text-[var(--muted)]">{label}</p>
      <p className={`mt-1 text-xl font-semibold ${color}`}>{value}</p>
      {converted ? <p className="mt-0.5 text-xs text-[var(--muted)]">≈ {converted}</p> : null}
      {hint ? <p className="mt-1 text-xs text-[var(--muted)]">{hint}</p> : null}
    </div>
  );
}
