'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { formatApiError } from '@/lib/error-formatter';
import { useToast } from '@/components/ToastProvider';

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        } catch {
          // ignore
        }
      }}
      className="rounded border border-[var(--border)] px-2 py-1 text-xs text-[var(--muted)] hover:text-[var(--foreground)]"
      aria-label={label}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

export function TwoFactorSetup() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string; qrCodeDataUrl?: string; recoveryCodes?: string[] } | null>(null);
  const [code, setCode] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [savedAck, setSavedAck] = useState(false);
  const { toast } = useToast();

  async function refresh() {
    try {
      const r = await api.get2FAStatus();
      setEnabled(r.mfaEnabled);
    } catch {
      setEnabled(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function begin() {
    setBusy(true);
    try {
      const r = await api.initiate2FA();
      setSetup(r);
      setRecoveryCodes(r.recoveryCodes || null);
      setSavedAck(false);
      setCode('');
      toast.info('2FA setup started', 'Scan the QR code and enter the 6-digit code.');
    } catch (e) {
      toast.error('Could not start 2FA setup', formatApiError(e).userMessage);
    } finally {
      setBusy(false);
    }
  }

  async function verify(token: string) {
    if (token.length !== 6 || busy) return;
    setBusy(true);
    try {
      const r = await api.verify2FA({ token });
      if (r.recoveryCodes?.length) setRecoveryCodes(r.recoveryCodes);
      setEnabled(true);
      setSetup(null);
      toast.success('Two-factor authentication enabled');
    } catch (e) {
      toast.error('Verification failed', formatApiError(e).userMessage);
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    if (disableCode.length !== 6) {
      toast.warning('Enter a 6-digit code to disable 2FA');
      return;
    }
    setBusy(true);
    try {
      await api.disable2FA({ token: disableCode });
      setEnabled(false);
      setSetup(null);
      setRecoveryCodes(null);
      setDisableCode('');
      toast.success('Two-factor authentication disabled');
    } catch (e) {
      toast.error('Could not disable 2FA', formatApiError(e).userMessage);
    } finally {
      setBusy(false);
    }
  }

  if (enabled === null) return <p className="text-sm text-[var(--muted)]">Loading 2FA status…</p>;

  return (
    <div className="space-y-4 max-w-xl" data-testid="two-factor-setup">
      {enabled ? (
        <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-full bg-[var(--success)]/15 px-2 py-1 text-xs font-semibold text-[var(--success)]">2FA Active</span>
          </div>
          <p className="mt-2 text-sm text-[var(--muted)]">Your account requires a one-time code during sign-in.</p>
          <div className="mt-4 space-y-2">
            <label className="block">
              <span className="block text-sm font-medium text-[var(--foreground)]">Enter 6-digit code to disable</span>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
                placeholder="000000"
              />
            </label>
            <button
              type="button"
              onClick={disable}
              disabled={busy}
              className="rounded-md border border-[var(--danger)] px-4 py-2 text-sm font-medium text-[var(--danger)] hover:bg-[var(--danger)]/10 disabled:opacity-50"
            >
              {busy ? 'Disabling…' : 'Disable 2FA'}
            </button>
          </div>
        </div>
      ) : !setup ? (
        <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
          <p className="text-sm text-[var(--muted)]">Add an extra layer of security with an authenticator app.</p>
          <button
            type="button"
            onClick={begin}
            disabled={busy}
            className="mt-3 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Starting…' : 'Enable 2FA'}
          </button>
        </div>
      ) : (
        <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4 space-y-4">
          <div>
            <p className="text-sm font-medium text-[var(--foreground)]">Scan this QR code</p>
            <p className="mt-1 text-xs text-[var(--muted)]">Use Google Authenticator, 1Password, Authy, or any TOTP app.</p>
            {setup.qrCodeDataUrl ? (
              <img src={setup.qrCodeDataUrl} alt="2FA QR code — scan with your authenticator app" className="mt-3 h-44 w-44 rounded border border-[var(--border)] bg-white p-2" />
            ) : (
              <div className="mt-3 rounded border border-[var(--border)] bg-[var(--background)] p-3 text-xs text-[var(--muted)]">
                QR image unavailable. Use the secret key below.
              </div>
            )}
          </div>

          <div>
            <p className="text-xs font-medium text-[var(--muted)]">Secret key (manual entry)</p>
            <div className="mt-1 flex items-center gap-2">
              <code className="block flex-1 overflow-x-auto rounded border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--foreground)]">{setup.secret}</code>
              <CopyButton value={setup.secret} label="Copy secret key" />
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void verify(code);
            }}
            className="block"
          >
            <label className="block">
              <span className="block text-sm font-medium text-[var(--foreground)]">Verification code</span>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, '').slice(0, 6);
                  setCode(v);
                  if (v.length === 6) void verify(v);
                }}
                className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm tracking-[0.3em] text-[var(--foreground)]"
                placeholder="000000"
                autoComplete="one-time-code"
              />
              <span className="mt-1 block text-xs text-[var(--muted)]">Enter the 6-digit code to confirm enrollment.</span>
            </label>
            <button
              type="submit"
              disabled={busy || code.length !== 6}
              className="mt-3 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-50"
            >
              {busy ? 'Verifying…' : 'Verify & enable'}
            </button>
          </form>
        </div>
      )}

      {recoveryCodes && recoveryCodes.length > 0 && (
        <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
          <p className="text-sm font-medium text-[var(--foreground)]">Recovery codes</p>
          <p className="mt-1 text-xs text-[var(--muted)]">Save these codes in a safe place. Each code can be used once if you lose your authenticator.</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {recoveryCodes.map((rc) => (
              <div key={rc} className="flex items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1.5">
                <code className="text-xs text-[var(--foreground)]">{rc}</code>
                <CopyButton value={rc} label={`Copy recovery code ${rc}`} />
              </div>
            ))}
          </div>
          <label className="mt-4 flex items-center gap-2 text-sm text-[var(--foreground)]">
            <input type="checkbox" checked={savedAck} onChange={(e) => setSavedAck(e.target.checked)} />
            I have saved my codes
          </label>
          <button
            type="button"
            disabled={!savedAck}
            onClick={() => { setRecoveryCodes(null); setSavedAck(false); }}
            className="mt-3 rounded-md border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-[var(--background)] disabled:opacity-50"
          >
            Done
          </button>
        </div>
      )}
    </div>
  );
}
