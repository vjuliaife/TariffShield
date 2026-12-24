import type { ReactNode } from 'react';

export function EmptyState({
  title,
  description,
  action,
  illustration = <EmptyBoxIllustration />,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  illustration?: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-dashed border-border bg-card px-4 py-10 text-center sm:px-10">
      <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-accent/10 text-accent">
        {illustration}
      </div>
      <h2 className="text-sm font-semibold">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-muted">{description}</p>
      {action ? <div className="mt-5 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function EmptyBoxIllustration() {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 64" className="h-12 w-12" fill="none">
      <path d="M11 20 32 10l21 10v24L32 54 11 44V20Z" stroke="currentColor" strokeWidth="3" />
      <path d="m11 20 21 11 21-11M32 31v23" stroke="currentColor" strokeWidth="3" />
      <path d="M24 16h16" stroke="var(--accent)" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
