export function Skeleton({ width = '100%', height = '1rem', className = '' }: { width?: string | number; height?: string | number; className?: string }) {
  return <span aria-hidden="true" className={`skeleton-shimmer ${className}`} style={{ width, height }} />;
}
