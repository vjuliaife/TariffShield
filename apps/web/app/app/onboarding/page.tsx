'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/Nav';
import { DepositWizard } from '@/components/DepositWizard';
import { api } from '@/lib/api';
import { getUser, isAuthenticated } from '@/lib/auth';
import { formatApiError, type FormattedError } from '@/lib/error-formatter';
import { useToast } from '@/components/ToastProvider';

type Step = 1 | 2 | 3 | 4;
type FormState = {
  legalName: string;
  ein: string;
  jurisdiction: string;
  annualDutyEstimate: string;
  importerId?: string;
  bondId?: number;
  registered?: boolean;
};

const STORAGE_KEY = 'tariffshield_onboarding_v1';

const steps: Array<{ id: Step; label: string }> = [
  { id: 1, label: 'Account' },
  { id: 2, label: 'KYC' },
  { id: 3, label: 'Register Bond' },
  { id: 4, label: 'Deposit' },
];

function defaultState(): FormState {
  return { legalName: '', ein: '', jurisdiction: 'US', annualDutyEstimate: '5000000' };
}

export default function OnboardingPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [step, setStep] = useState<Step>(1);
  const [form, setForm] = useState<FormState>(defaultState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormattedError | string | null>(null);
  const [userEmail, setUserEmail] = useState('');
  const [userName, setUserName] = useState('');

  useEffect(() => {
    if (!isAuthenticated()) {
      router.replace('/login');
      return;
    }
    const u = getUser();
    if (u?.role !== 'importer') {
      router.replace(u?.role === 'surety_admin' ? '/surety' : '/login');
      return;
    }
    setUserEmail(u.email || '');
    try {
      const raw = window.sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { step?: Step; form?: FormState; userId?: string };
        if (parsed.userId === u.id) {
          if (parsed.form) setForm({ ...defaultState(), ...parsed.form });
          if (parsed.step && [1, 2, 3, 4].includes(parsed.step)) setStep(parsed.step);
        }
      }
    } catch {
      // ignore malformed session state
    }
    void (async () => {
      try {
        const me = await api.getProfile();
        setUserName(me.user.fullName || '');
        if (me.user.email) setUserEmail(me.user.email);
      } catch {
        // session fallback is enough
      }
      try {
        const list = await api.listImporters();
        const first = list.importers?.[0];
        if (first) {
          setForm((prev) => ({
            ...prev,
            importerId: first.id,
            bondId: Number((first as any).bondId),
            registered: true,
            legalName: prev.legalName || (first as any).legalName || '',
          }));
        }
      } catch {
        // no-op
      }
    })();
  }, [router]);

  useEffect(() => {
    const u = getUser();
    if (!u) return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ step, form, userId: u.id }));
    } catch {
      // ignore
    }
  }, [step, form]);

  const canGoBackTo = (target: Step) => target < step || (target === 3 && !!form.registered);

  function goNext() {
    setError(null);
    setStep((s) => (s < 4 ? ((s + 1) as Step) : s));
  }

  async function submitRegistration() {
    setBusy(true);
    setError(null);
    try {
      const annualDuty = Number(form.annualDutyEstimate);
      if (!form.legalName.trim()) throw new Error('Company legal name is required.');
      if (!Number.isFinite(annualDuty) || annualDuty < 100) throw new Error('Annual duty estimate must be at least $100.');
      const stroops = BigInt(Math.round(annualDuty * 0.05 * 1e7));
      const result = await api.createImporter({
        legalName: form.legalName.trim(),
        ein: form.ein.trim() || undefined,
        bondId: Math.floor(Date.now() / 1000),
        initialRequiredCollateral: stroops.toString(),
      });
      const importerId = (result as any).importer?.id;
      const bondId = (result as any).importer?.bondId;
      setForm((prev) => ({ ...prev, importerId, bondId, registered: true }));
      toast.success('Importer registered', 'Your bond was created on-chain.');
      setStep(4);
    } catch (e) {
      const fe = formatApiError(e);
      setError(fe);
      toast.error('Registration failed', fe.userMessage);
    } finally {
      setBusy(false);
    }
  }

  function finish() {
    try {
      window.sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    router.replace('/app');
  }

  const progress = useMemo(() => ((step - 1) / (steps.length - 1)) * 100, [step]);

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-4xl px-6 py-10">
        <div className="mb-8">
          <p className="text-xs uppercase tracking-wide text-[var(--muted)]">Importer onboarding</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[var(--foreground)]">Set up your bond</h1>
          <p className="mt-2 text-sm text-[var(--muted)]">Complete these steps to activate your TariffShield account.</p>
        </div>

        <div className="mb-8">
          <div className="h-2 overflow-hidden rounded-full bg-[var(--border)]" aria-hidden="true">
            <div className="h-full bg-[var(--accent)] transition-all" style={{ width: `${progress}%` }} />
          </div>
          <ol className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Onboarding progress">
            {steps.map((s) => {
              const complete = s.id < step || (s.id === 3 && !!form.registered && step > 3);
              const current = s.id === step;
              const clickable = canGoBackTo(s.id);
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => clickable && setStep(s.id)}
                    disabled={!clickable}
                    aria-current={current ? 'step' : undefined}
                    className={`flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left text-sm ${
                      current
                        ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--foreground)]'
                        : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted)]'
                    } ${clickable ? 'hover:border-[var(--accent)]/60' : 'opacity-80'}`}
                  >
                    <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${
                      complete ? 'border-[var(--success)] bg-[var(--success)]/15 text-[var(--success)]' : 'border-[var(--border)] text-[var(--muted)]'
                    }`}>
                      {complete ? '✓' : s.id}
                    </span>
                    <span className="font-medium">{s.label}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>

        <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-6">
          {step === 1 && (
            <div className="max-w-xl space-y-4">
              <h2 className="text-lg font-semibold text-[var(--foreground)]">Account</h2>
              <p className="text-sm text-[var(--muted)]">Your account is ready. Confirm your details and continue.</p>
              <label className="block">
                <span className="block text-sm font-medium text-[var(--foreground)]">Name</span>
                <input value={userName || '—'} readOnly className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--muted)]" />
              </label>
              <label className="block">
                <span className="block text-sm font-medium text-[var(--foreground)]">Email</span>
                <input value={userEmail} readOnly className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--muted)]" />
              </label>
              <div className="pt-2">
                <button type="button" onClick={goNext} className="rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90">
                  Continue
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="max-w-xl space-y-4">
              <h2 className="text-lg font-semibold text-[var(--foreground)]">KYC information</h2>
              <p className="text-sm text-[var(--muted)]">Provide the business details used for your importer bond registration.</p>
              <label className="block">
                <span className="block text-sm font-medium text-[var(--foreground)]">Company legal name</span>
                <input
                  value={form.legalName}
                  onChange={(e) => setForm((p) => ({ ...p, legalName: e.target.value }))}
                  className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
                  placeholder="Acme Imports Inc."
                  required
                />
              </label>
              <label className="block">
                <span className="block text-sm font-medium text-[var(--foreground)]">EIN</span>
                <input
                  value={form.ein}
                  onChange={(e) => setForm((p) => ({ ...p, ein: e.target.value }))}
                  className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
                  placeholder="12-3456789"
                />
              </label>
              <label className="block">
                <span className="block text-sm font-medium text-[var(--foreground)]">Jurisdiction</span>
                <input
                  value={form.jurisdiction}
                  onChange={(e) => setForm((p) => ({ ...p, jurisdiction: e.target.value }))}
                  className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
                  placeholder="US"
                />
              </label>
              <label className="block">
                <span className="block text-sm font-medium text-[var(--foreground)]">Annual duty estimate (USD)</span>
                <input
                  type="number"
                  min={100}
                  value={form.annualDutyEstimate}
                  onChange={(e) => setForm((p) => ({ ...p, annualDutyEstimate: e.target.value }))}
                  className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
                />
              </label>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setStep(1)} className="rounded-md border border-[var(--border)] px-4 py-2 text-sm hover:bg-[var(--background)]">Back</button>
                <button
                  type="button"
                  onClick={() => {
                    if (!form.legalName.trim()) { setError({ userMessage: 'Company legal name is required.', rawMessage: '', isTechnical: false, severity: 'warning' } as any); return; }
                    setError(null);
                    setStep(3);
                  }}
                  className="rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90"
                >
                  Continue
                </button>
              </div>
              {error ? <p className="text-sm text-[var(--danger)]">{typeof error === 'string' ? error : error.userMessage}</p> : null}
            </div>
          )}

          {step === 3 && (
            <div className="max-w-xl space-y-4">
              <h2 className="text-lg font-semibold text-[var(--foreground)]">Register bond</h2>
              <p className="text-sm text-[var(--muted)]">Create your importer record and register the bond on-chain.</p>
              <div className="rounded-md border border-[var(--border)] bg-[var(--background)] p-4 text-sm">
                <dl className="space-y-2">
                  <div className="flex justify-between gap-4"><dt className="text-[var(--muted)]">Company</dt><dd className="text-[var(--foreground)]">{form.legalName || '—'}</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-[var(--muted)]">EIN</dt><dd className="text-[var(--foreground)]">{form.ein || '—'}</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-[var(--muted)]">Jurisdiction</dt><dd className="text-[var(--foreground)]">{form.jurisdiction || '—'}</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-[var(--muted)]">Annual duty estimate</dt><dd className="text-[var(--foreground)]">${form.annualDutyEstimate}</dd></div>
                </dl>
              </div>
              {form.registered && form.importerId ? (
                <div className="rounded-md border border-[var(--success)]/30 bg-[var(--success)]/10 p-3 text-sm text-[var(--success)]">
                  Bond registered. Importer ID: <span className="font-mono">{form.importerId}</span>
                </div>
              ) : null}
              {error ? <p className="text-sm text-[var(--danger)]">{typeof error === 'string' ? error : error.userMessage}</p> : null}
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setStep(2)} className="rounded-md border border-[var(--border)] px-4 py-2 text-sm hover:bg-[var(--background)]">Back</button>
                {form.registered ? (
                  <button type="button" onClick={goNext} className="rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90">Continue</button>
                ) : (
                  <button type="button" onClick={submitRegistration} disabled={busy} className="rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-50">
                    {busy ? 'Registering…' : 'Register bond'}
                  </button>
                )}
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="max-w-xl space-y-4">
              <h2 className="text-lg font-semibold text-[var(--foreground)]">Initial deposit</h2>
              <p className="text-sm text-[var(--muted)]">Fund your bond collateral now, or skip and do it later from the dashboard.</p>
              {form.importerId ? (
                <DepositWizard
                  importerId={form.importerId}
                  bucket="collateral"
                  onDone={async () => { finish(); }}
                  setError={setError}
                  onCancel={finish}
                />
              ) : (
                <p className="text-sm text-[var(--danger)]">Importer registration is required before deposit.</p>
              )}
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setStep(3)} className="rounded-md border border-[var(--border)] px-4 py-2 text-sm hover:bg-[var(--background)]">Back</button>
                <button type="button" onClick={finish} className="rounded-md border border-[var(--border)] px-4 py-2 text-sm hover:bg-[var(--background)]">Skip for now</button>
              </div>
              {error ? <p className="text-sm text-[var(--danger)]">{typeof error === 'string' ? error : error.userMessage}</p> : null}
            </div>
          )}
        </section>
      </main>
    </>
  );
}
