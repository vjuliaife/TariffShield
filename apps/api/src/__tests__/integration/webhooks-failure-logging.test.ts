/**
 * Tests for structured failure logging in webhook delivery (issue #1817).
 *
 * Verifies that executeWebhookDelivery logs structured warnings when a delivery
 * attempt fails and is eligible for retry, and structured errors when attempts
 * are exhausted or unrecoverable.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

function stub(name: string, value: string) {
  if (!process.env[name]) process.env[name] = value;
}

stub('DATABASE_URL', 'postgres://test:test@localhost:5432/tariffshield_test');
stub('JWT_SECRET', 'test-stub-jwt-secret-not-used-by-this-suite-00000');
stub('STELLAR_RPC_URL', 'https://soroban-testnet.stellar.org');
stub('STELLAR_HORIZON_URL', 'https://horizon-testnet.stellar.org');
stub('STELLAR_NETWORK_PASSPHRASE', 'Test SDF Network ; September 2015');
stub('TARIFF_SHIELD_CONTRACT_ID', 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
stub('PLATFORM_STELLAR_SECRET', 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB');
stub('SURETY_STELLAR_SECRET', 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC');

const { executeWebhookDelivery, webhookLogger } = await import('../../services/webhooks.js');
const { pool } = await import('../../db.js');

type WebhookSubscriptionRow = import('../../services/webhooks.js').WebhookSubscriptionRow;

describe('Webhook Delivery Failure Logging (#1817)', () => {
  const originalFetch = globalThis.fetch;
  const originalPoolQuery = pool.query;
  const originalSetTimeout = globalThis.setTimeout;

  const mockSubscription: WebhookSubscriptionRow = {
    id: 'sub_test_123',
    importer_id: 'imp_test_456',
    target_url: 'https://example.com/webhook-receiver',
    secret: 'whsec_test_secret_abc123',
    event_types: ['deposit', 'top_up'],
    is_active: true,
    created_at: new Date(),
    updated_at: new Date(),
  };

  const warnCalls: Array<{ obj: any; msg: string }> = [];
  const errorCalls: Array<{ obj: any; msg: string }> = [];

  const originalWarn = webhookLogger.warn.bind(webhookLogger);
  const originalError = webhookLogger.error.bind(webhookLogger);

  beforeEach(() => {
    warnCalls.length = 0;
    errorCalls.length = 0;

    (webhookLogger as any).warn = (obj: any, msg: string) => {
      warnCalls.push({ obj, msg });
    };
    (webhookLogger as any).error = (obj: any, msg: string) => {
      errorCalls.push({ obj, msg });
    };

    // Mock setTimeout to prevent delayed retry timers from keeping the test runner alive
    globalThis.setTimeout = ((fn: any, delay?: number, ...args: any[]) => {
      // noop in test or return a dummy timer
      return 12345 as any;
    }) as any;
    pool.query = (async (_query: string, values: any[]) => {
      return {
        rowCount: 1,
        rows: [
          {
            id: 'del_test_789',
            subscription_id: values[0],
            importer_id: values[1],
            event_type: values[2],
            payload: values[3],
            attempt_number: values[4],
            status_code: values[5],
            response_body: values[6],
            error_message: values[7],
            delivered_at: values[8],
            next_retry_at: values[9],
            status: values[10],
            created_at: new Date(),
          },
        ],
      };
    }) as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
    pool.query = originalPoolQuery;
    webhookLogger.warn = originalWarn;
    webhookLogger.error = originalError;
  });

  it('logs a warning when a delivery attempt fails and retry is scheduled', async () => {
    globalThis.fetch = async () => {
      return new Response('Internal Server Error', { status: 500 });
    };

    const delivery = await executeWebhookDelivery(
      mockSubscription,
      'deposit',
      { amount: 10000, currency: 'USD' },
      1 // attempt 1 of 4 (canRetry = true)
    );

    assert.equal(delivery.status, 'pending_retry');
    assert.equal(delivery.status_code, 500);
    assert.equal(delivery.error_message, 'HTTP status 500');

    assert.equal(warnCalls.length, 1);
    assert.equal(errorCalls.length, 0);

    const warnLog = warnCalls[0]!;
    assert.equal(warnLog.obj.subscriptionId, mockSubscription.id);
    assert.equal(warnLog.obj.importerId, mockSubscription.importer_id);
    assert.equal(warnLog.obj.eventType, 'deposit');
    assert.equal(warnLog.obj.attemptNumber, 1);
    assert.equal(warnLog.obj.statusCode, 500);
    assert.equal(warnLog.obj.errorMessage, 'HTTP status 500');
    assert.equal(warnLog.obj.targetUrl, mockSubscription.target_url);
    assert.ok(warnLog.obj.nextRetryAt instanceof Date);
    assert.match(warnLog.msg, /attempt 1 failed; retry scheduled in 15000ms/);
  });

  it('logs an error when delivery fails on the final attempt (attempts exhausted)', async () => {
    globalThis.fetch = async () => {
      throw new Error('Connection refused');
    };

    const delivery = await executeWebhookDelivery(
      mockSubscription,
      'top_up',
      { topUpId: 'tu_999' },
      4 // final attempt (BACKOFF_DELAYS_MS.length - 1 = 4)
    );

    assert.equal(delivery.status, 'failed');
    assert.equal(delivery.status_code, null);
    assert.equal(delivery.error_message, 'Connection refused');

    assert.equal(warnCalls.length, 0);
    assert.equal(errorCalls.length, 1);

    const errorLog = errorCalls[0]!;
    assert.equal(errorLog.obj.subscriptionId, mockSubscription.id);
    assert.equal(errorLog.obj.importerId, mockSubscription.importer_id);
    assert.equal(errorLog.obj.eventType, 'top_up');
    assert.equal(errorLog.obj.attemptNumber, 4);
    assert.equal(errorLog.obj.statusCode, null);
    assert.equal(errorLog.obj.errorMessage, 'Connection refused');
    assert.equal(errorLog.obj.targetUrl, mockSubscription.target_url);
    assert.match(errorLog.msg, /failed permanently after 4 attempts/);
  });

  it('does not log failure warnings or errors on successful delivery', async () => {
    globalThis.fetch = async () => {
      return new Response('{"received":true}', { status: 200 });
    };

    const delivery = await executeWebhookDelivery(
      mockSubscription,
      'deposit',
      { amount: 5000 },
      1
    );

    assert.equal(delivery.status, 'success');
    assert.equal(delivery.status_code, 200);
    assert.equal(warnCalls.length, 0);
    assert.equal(errorCalls.length, 0);
  });
});
