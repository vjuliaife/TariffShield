'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/Nav';
import { PasswordChangeForm } from '@/components/PasswordChangeForm';
import { TwoFactorSetup } from '@/components/TwoFactorSetup';
import { api } from '@/lib/api';
import { getUser, isAuthenticated } from '@/lib/auth';
import { formatApiError } from '@/lib/error-formatter';
import { useToast } from '@/components/ToastProvider';

type TabKey = 'profile' | 'security' | 'notifications';

type ProfileForm = {
  fullName: string;
  email: string;
  companyName: string;
};

const NOTIFICATION_TYPES = [
  { key: 'shortfall_warning', label: 'Shortfall warnings' },
  { key: 'clawback_events', label: 'Clawback events' },
  { key: 'deposit_confirmations', label: 'Deposit confirmations' },
  { key: 'yield_accrual', label: 'Yield accrual' },
] as const;

export default function SettingsPage() {
  const router = useRouter();
  const [tab, setTab] = useState<TabKey>('profile');
  const [profile, setProfile] = useState<ProfileForm>({ fullName: '', email: '', companyName: '' });
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [notif, setNotif] = useState<Record<string, { email: boolean; in_app: boolean }>>({
    shortfall_warning: { email: true, in_app: true },
    clawback_events: { email: true, in_app: true },
    deposit_confirmations: { email: true, in_app: true },
    yield_accrual: { email: true, in_app: true },
  });
  const [notifLocked, setNotifLocked] = useState<Record<string, { email: boolean; in_app: boolean }>>({});
  const [loadingNotif, setLoadingNotif] = useState(true);
  const [savingNotif, setSavingNotif] = useState(false);
  const [notifError, setNotifError] = useState<string | null>(null);
  const { toast } = useToast();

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
    void loadProfile();
    void loadNotifications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  async function loadProfile() {
    setLoadingProfile(true);
    setProfileError(null);
    try {
      const me = await api.getProfile();
      const local = getUser();
      const stored = typeof window !== 'undefined' ? window.localStorage.getItem('tariffshield_profile') : null;
      const extra = stored ? (JSON.parse(stored) as Partial<ProfileForm>) : {};
      setProfile({
        fullName: (extra.fullName as string) || '',
        email: me.user.email || local?.email || '',
        companyName: (extra.companyName as string) || '',
      });
      if (local) {
        window.localStorage.setItem('tariffshield_user', JSON.stringify({ ...local, email: me.user.email }));
      }
    } catch (e) {
      const local = getUser();
      const stored = typeof window !== 'undefined' ? window.localStorage.getItem('tariffshield_profile') : null;
      const extra = stored ? (JSON.parse(stored) as Partial<ProfileForm>) : {};
      setProfile((p) => ({ ...p, email: local?.email || '', fullName: (extra.fullName as string) || '', companyName: (extra.companyName as string) || '' }));
      setProfileError(formatApiError(e).userMessage);
    } finally {
      setLoadingProfile(false);
    }
  }

  async function loadNotifications() {
    setLoadingNotif(true);
    setNotifError(null);
    try {
      const r = await api.getNotificationPreferences();
      const next: Record<string, { email: boolean; in_app: boolean }> = { ...notif };
      const locked: Record<string, { email: boolean; in_app: boolean }> = {};
      for (const p of r.preferences || []) {
        if (!next[p.eventType]) next[p.eventType] = { email: true, in_app: true };
        if (p.channel === 'email' || p.channel === 'in_app') {
          next[p.eventType] = { ...next[p.eventType], [p.channel]: p.enabled };
          locked[p.eventType] = { ...(locked[p.eventType] || { email: false, in_app: false }), [p.channel]: !!p.locked };
        }
      }
      setNotif(next);
      setNotifLocked(locked);
    } catch (e) {
      setNotifError(formatApiError(e).userMessage);
    } finally {
      setLoadingNotif(false);
    }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setProfileError(null);
    try {
      const r = await api.updateProfile({
        fullName: profile.fullName,
        companyName: profile.companyName,
        email: profile.email,
      });
      const local = getUser();
      if (local && r.user?.email) {
        window.localStorage.setItem('tariffshield_user', JSON.stringify({ ...local, email: r.user.email }));
      }
      window.localStorage.setItem('tariffshield_profile', JSON.stringify({ fullName: profile.fullName, companyName: profile.companyName }));
      toast.success('Profile saved');
    } catch (e) {
      const msg = formatApiError(e).userMessage;
      setProfileError(msg);
      toast.error('Could not save profile', msg);
    } finally {
      setSavingProfile(false);
    }
  }

  async function saveNotifications(e: React.FormEvent) {
    e.preventDefault();
    setSavingNotif(true);
    setNotifError(null);
    try {
      const prefs: Array<{ eventType: string; channel: string; enabled: boolean }> = [];
      for (const t of NOTIFICATION_TYPES) {
        const v = notif[t.key] || { email: true, in_app: true };
        prefs.push({ eventType: t.key, channel: 'email', enabled: v.email });
        prefs.push({ eventType: t.key, channel: 'in_app', enabled: v.in_app });
      }
      await api.updateNotificationPreferences(prefs);
      toast.success('Notification preferences saved');
    } catch (e) {
      const msg = formatApiError(e).userMessage;
      setNotifError(msg);
      toast.error('Could not save notification preferences', msg);
    } finally {
      setSavingNotif(false);
    }
  }

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: 'profile', label: 'Profile' },
    { key: 'security', label: 'Security' },
    { key: 'notifications', label: 'Notifications' },
  ];

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-5xl px-6 py-10">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--foreground)]">Settings</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">Manage your profile, security, and notification preferences.</p>
        </div>

        <div role="tablist" aria-label="Settings sections" className="flex flex-wrap gap-2 border-b border-[var(--border)]">
          {tabs.map((t) => (
            <button
              key={t.key}
              role="tab"
              id={`settings-tab-${t.key}`}
              aria-selected={tab === t.key}
              aria-controls={`settings-panel-${t.key}`}
              tabIndex={tab === t.key ? 0 : -1}
              onClick={() => setTab(t.key)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                e.preventDefault();
                const idx = tabs.findIndex((x) => x.key === t.key);
                const next = e.key === 'ArrowRight' ? tabs[(idx + 1) % tabs.length] : tabs[(idx - 1 + tabs.length) % tabs.length];
                setTab(next!.key);
                document.getElementById(`settings-tab-${next!.key}`)?.focus();
              }}
              className={`-mb-px rounded-t-md border px-4 py-2 text-sm font-medium ${
                tab === t.key
                  ? 'border-[var(--border)] border-b-[var(--card)] bg-[var(--card)] text-[var(--foreground)]'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--foreground)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <section
          role="tabpanel"
          id="settings-panel-profile"
          aria-labelledby="settings-tab-profile"
          hidden={tab !== 'profile'}
          className="rounded-b-lg rounded-tr-lg border border-[var(--border)] bg-[var(--card)] p-6"
        >
          {tab === 'profile' && (
            <>
              <h2 className="text-lg font-semibold text-[var(--foreground)]">Profile</h2>
              <p className="mt-1 text-sm text-[var(--muted)]">Update the account details used across TariffShield.</p>
              <form onSubmit={saveProfile} className="mt-6 max-w-xl space-y-4">
                <label className="block">
                  <span className="block text-sm font-medium text-[var(--foreground)]">Full name</span>
                  <input
                    value={profile.fullName}
                    onChange={(e) => setProfile((p) => ({ ...p, fullName: e.target.value }))}
                    className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
                    placeholder="Your full name"
                  />
                </label>
                <label className="block">
                  <span className="block text-sm font-medium text-[var(--foreground)]">Email</span>
                  <input
                    type="email"
                    value={profile.email}
                    onChange={(e) => setProfile((p) => ({ ...p, email: e.target.value }))}
                    className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
                    placeholder="you@company.com"
                    required
                  />
                </label>
                <label className="block">
                  <span className="block text-sm font-medium text-[var(--foreground)]">Company name</span>
                  <input
                    value={profile.companyName}
                    onChange={(e) => setProfile((p) => ({ ...p, companyName: e.target.value }))}
                    className="mt-1 block w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
                    placeholder="Company legal name"
                  />
                </label>
                {profileError ? <p className="text-sm text-[var(--danger)]">{profileError}</p> : null}
                <button
                  type="submit"
                  disabled={savingProfile || loadingProfile}
                  className="rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-50"
                >
                  {savingProfile ? 'Saving…' : 'Save profile'}
                </button>
              </form>
            </>
          )}
        </section>

        <section
          role="tabpanel"
          id="settings-panel-security"
          aria-labelledby="settings-tab-security"
          hidden={tab !== 'security'}
          className="rounded-b-lg rounded-tr-lg border border-[var(--border)] bg-[var(--card)] p-6"
        >
          {tab === 'security' && (
            <div className="space-y-8">
              <div>
                <h2 className="text-lg font-semibold text-[var(--foreground)]">Password</h2>
                <p className="mt-1 text-sm text-[var(--muted)]">Change your password. You will be signed out after a successful update.</p>
                <div className="mt-4">
                  <PasswordChangeForm />
                </div>
              </div>
              <div className="border-t border-[var(--border)] pt-8">
                <h2 className="text-lg font-semibold text-[var(--foreground)]">Two-factor authentication</h2>
                <p className="mt-1 text-sm text-[var(--muted)]">Protect your account with a time-based one-time code.</p>
                <div className="mt-4">
                  <TwoFactorSetup />
                </div>
              </div>
            </div>
          )}
        </section>

        <section
          role="tabpanel"
          id="settings-panel-notifications"
          aria-labelledby="settings-tab-notifications"
          hidden={tab !== 'notifications'}
          className="rounded-b-lg rounded-tr-lg border border-[var(--border)] bg-[var(--card)] p-6"
        >
          {tab === 'notifications' && (
            <>
              <h2 className="text-lg font-semibold text-[var(--foreground)]">Notification preferences</h2>
              <p className="mt-1 text-sm text-[var(--muted)]">Choose how you receive important bond and account alerts.</p>
              <form onSubmit={saveNotifications} className="mt-6 space-y-4">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] text-sm">
                    <thead>
                      <tr className="border-b border-[var(--border)] text-left text-[var(--muted)]">
                        <th className="py-2 pr-4 font-medium">Event</th>
                        <th className="py-2 pr-4 font-medium">Email</th>
                        <th className="py-2 font-medium">In-app</th>
                      </tr>
                    </thead>
                    <tbody>
                      {NOTIFICATION_TYPES.map((t) => {
                        const v = notif[t.key] || { email: true, in_app: true };
                        const locked = notifLocked[t.key] || { email: false, in_app: false };
                        return (
                          <tr key={t.key} className="border-b border-[var(--border)] last:border-0">
                            <td className="py-3 pr-4 text-[var(--foreground)]">{t.label}</td>
                            <td className="py-3 pr-4">
                              <label className="inline-flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={v.email}
                                  disabled={locked.email}
                                  onChange={(e) => setNotif((n) => ({ ...n, [t.key]: { ...v, email: e.target.checked } }))}
                                />
                                <span className="text-xs text-[var(--muted)]">{locked.email ? 'Required' : 'Email'}</span>
                              </label>
                            </td>
                            <td className="py-3">
                              <label className="inline-flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={v.in_app}
                                  disabled={locked.in_app}
                                  onChange={(e) => setNotif((n) => ({ ...n, [t.key]: { ...v, in_app: e.target.checked } }))}
                                />
                                <span className="text-xs text-[var(--muted)]">{locked.in_app ? 'Required' : 'In-app'}</span>
                              </label>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {notifError ? <p className="text-sm text-[var(--danger)]">{notifError}</p> : null}
                <button
                  type="submit"
                  disabled={savingNotif || loadingNotif}
                  className="rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-50"
                >
                  {savingNotif ? 'Saving…' : 'Save notification preferences'}
                </button>
              </form>
            </>
          )}
        </section>
      </main>
    </>
  );
}
