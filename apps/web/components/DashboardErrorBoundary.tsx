'use client';

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { api } from '@/lib/api';

export class DashboardErrorBoundary extends Component<{ children: ReactNode; fallbackTitle?: string }, { error: Error | null; retryKey: number }> {
  state = { error: null, retryKey: 0 } as { error: Error | null; retryKey: number };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    if (process.env.NODE_ENV !== 'production') console.error('Dashboard section failed', error, info);
    void api.logClientError({ message: error.message, stack: error.stack, component: this.props.fallbackTitle });
  }
  render() {
    if (!this.state.error) return <>{this.props.children}</>;
    return <div className="rounded-lg border border-danger bg-danger/10 p-4 text-sm" role="alert"><p className="font-semibold text-danger">⚠ {this.props.fallbackTitle || 'This section failed to load'}</p><p className="mt-1 text-muted">You can retry this section without losing the rest of the dashboard.</p><button type="button" onClick={() => this.setState((state) => ({ error: null, retryKey: state.retryKey + 1 }))} className="mt-3 rounded-md border border-danger px-3 py-1.5 text-sm text-danger hover:bg-danger/10">Retry</button></div>;
  }
}
