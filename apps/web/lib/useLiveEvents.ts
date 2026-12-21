'use client';

import { useEffect, useRef, useState } from 'react';
import { getToken } from '@/lib/auth';

export type LiveEventMessage = {
  type?: string;
  importerId?: string;
  account?: {
    requiredCollateral?: string;
    collateralBalance?: string;
    reserveBalance?: string;
    yieldAccrued?: string;
  };
  event?: {
    id: string;
    kind: string;
    amount: string | null;
    txHash: string;
    txUrl: string | null;
    createdAt: string;
  };
  [key: string]: unknown;
};

export function useLiveEvents(onEvent: (event: LiveEventMessage) => void) {
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    let retry = 0;
    let timer: number | null = null;
    let poller: number | null = null;

    const startPolling = () => {
      if (poller) return;
      poller = window.setInterval(() => {
        onEventRef.current({ type: 'poll' });
      }, 30000);
    };

    const stopPolling = () => {
      if (poller) {
        window.clearInterval(poller);
        poller = null;
      }
    };

    const connect = () => {
      if (closed) return;
      const token = getToken();
      const base = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002').replace(/\/$/, '');
      const url = `${base}/api/events/stream${token ? `?token=${encodeURIComponent(token)}` : ''}`;
      try {
        es = new EventSource(url);
      } catch {
        startPolling();
        scheduleReconnect();
        return;
      }

      es.onopen = () => {
        if (closed) return;
        setConnected(true);
        setReconnecting(false);
        setRetryCount(0);
        retry = 0;
        stopPolling();
      };

      es.onmessage = (msg) => {
        try {
          const data = JSON.parse(msg.data) as LiveEventMessage;
          onEventRef.current(data);
        } catch {
          onEventRef.current({ type: 'message' });
        }
      };

      es.onerror = () => {
        if (closed) return;
        setConnected(false);
        try {
          es?.close();
        } catch {
          // ignore
        }
        es = null;
        startPolling();
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      if (closed) return;
      const delay = Math.min(30000, 1000 * Math.pow(2, retry));
      retry += 1;
      setRetryCount(retry);
      setReconnecting(true);
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(connect, delay);
    };

    connect();

    return () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      stopPolling();
      try {
        es?.close();
      } catch {
        // ignore
      }
    };
  }, []);

  return { connected, reconnecting, retryCount };
}
