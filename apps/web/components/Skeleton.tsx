export function Skeleton({
  width = '100%',
  height = '1rem',
  className = '',
}: {
  width?: string | number;
  height?: string | number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`skeleton-shimmer ${className}`}
      style={{ width, height }}
    />
  );
}

export function SkeletonRows({ count, className = '' }: { count: number; className?: string }) {
  return (
    <div className={className} aria-label="Loading">
      {Array.from({ length: count }, (_, index) => (
        <Skeleton key={index} height="3.75rem" className="rounded-md" />
      ))}
    </div>
  );
}
