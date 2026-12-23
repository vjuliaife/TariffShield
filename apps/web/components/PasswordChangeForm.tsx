'use client';

import { useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { logout } from '@/lib/auth';
import { formatApiError } from '@/lib/error-formatter';
import { useToast } from '@/components/ToastProvider';

function strengthLabel(pw: string): { label: string; score: number } {
  let score = 0;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (pw.length >= 16) score++;
  if (!pw) return { label: 'Weak', score: 0 };
  if (score <= 2) return { label: 'Weak', score: 1 };
  if (score === 3) return { label: 'Fair', score: 2 };
  if (score === 4) return { label: 'Strong', score: 3 };
  return { label: 'Very Strong', score: 4 };
}

function meetsRules(pw: string): string | null {
  if (pw.length < 12) return 'Password must be at least 12 characters.';
  if (!/[A-Z]/.test(pw)) return 'Password must include an uppercase letter.';
  if (!/[a-z]/.test(pw)) return 'Password must include a lowercase letter.';
  if (!/\d/.test(pw)) return 'Password must include a digit.';
  if (!/[^A-Za-z0-9]/.test(pw)) return 'Password must include a special character.';
  return null;
}

export function PasswordChangeForm() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState({ current: false, next: false, confirm: false });
  const [errors, setErrors] = useState<{ current?: string; next?: string; confirm?: string }>({});
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const strength = useMemo(() => strengthLabel(newPassword), [newPassword]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const nextErrors: { current?: string; next?: string; confirm?: string } = {};
    if (!currentPassword) nextErrors.current = 'Current password is required.';
    const rule = meetsRules(newPassword);
    if (rule) nextErrors.next = rule;
    if (confirm !== newPassword) nextErrors.confirm = 'Passwords do not match.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setBusy(true);
    try {
      await api.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirm('');
      setErrors({});
      toast.success('Password updated', 'You will be signed out to re-authenticate.');
      window.setTimeout(() => {
        logout();
        window.location.assign('/login');
      }, 3000);
    } catch (err) {
      const msg = formatApiError(err).userMessage;
      if (/current password/i.test(msg) || /incorrect/i.test(msg) || /invalid/i.test(msg)) {
        setErrors({ current: 'Current password is incorrect.' });
      } else {
        setErrors({ next: msg });
      }
      toast.error('Password update failed', msg);
    } finally {
      setBusy(false);
    }
  }

  const barColors = ['bg-[var(--danger)]', 'bg-[var(--warning,#d97706)]', 'bg-[var(--accent)]', 'bg-[var(--success)]'];
  const barColor = barColors[Math.max(0, strength.score - 1)] || barColors[0];

  return (
    <form onSubmit={onSubmit} className="space-y-4 max-w-xl">
      <Field
        label="Current password"
        value={currentPassword}
        onChange={setCurrentPassword}
        type={show.current ? 'text' : 'password'}
        autoComplete="current-password"
        error={errors.current}
        toggle={() => setShow((s) => ({ ...s, current: !s.current }))}
        shown={show.current}
      />
      <div>
        <Field
          label="New password"
          value={newPassword}
          onChange={setNewPassword}
          type={show.next ? 'text' : 'password'}
          autoComplete="new-password"
          error={errors.next}
          toggle={() => setShow((s) => ({ ...s, next: !s.next }))}
          shown={show.next}
        />
        <div className="mt-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--muted)]">Password strength</span>
            <span className="text-[var(--foreground)]">{strength.label}</span>
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]" aria-hidden="true">
            <div className={`h-full ${barColor} transition-all`} style={{ width: `${(strength.score / 4) * 100}%` }} />
          </div>
        </div>
      </div>
      <Field
        label="Confirm new password"
        value={confirm}
        onChange={setConfirm}
        type={show.confirm ? 'text' : 'password'}
        autoComplete="new-password"
        error={errors.confirm}
        toggle={() => setShow((s) => ({ ...s, confirm: !s.confirm }))}
        shown={show.confirm}
      />
      <button
        type="submit"
        disabled={busy}
        className="rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-50"
      >
        {busy ? 'Updating…' : 'Update password'}
      </button>
    </form>
  );
}

function Field({
  label,
  value,
  onChange,
  type,
  autoComplete,
  error,
  toggle,
  shown,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type: string;
  autoComplete?: string;
  error?: string;
  toggle: () => void;
  shown: boolean;
}) {
  const id = `password-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const errorId = `${id}-error`;
  return (
    <div className="block">
      <label htmlFor={id} className="block text-sm font-medium text-[var(--foreground)]">{label}</label>
      <div className="mt-1 flex rounded-md border border-[var(--border)] bg-[var(--card)] focus-within:border-[var(--accent)]">
        <input
          id={id}
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className="min-w-0 flex-1 rounded-l-md bg-transparent px-3 py-2 text-sm text-[var(--foreground)] outline-none"
        />
        <button
          type="button"
          onClick={toggle}
          className="rounded-r-md border-l border-[var(--border)] px-3 text-xs text-[var(--muted)] hover:text-[var(--foreground)]"
          aria-label={shown ? `Hide ${label}` : `Show ${label}`}
          aria-pressed={shown}
        >
          {shown ? 'Hide' : 'Show'}
        </button>
      </div>
      {error ? <span id={errorId} className="mt-1 block text-xs text-[var(--danger)]">{error}</span> : null}
    </div>
  );
}
