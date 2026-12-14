import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { PageHeader, SectionHeading } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { ThemeToggle } from '@/components/ThemeToggle';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ErrorState, LoadingSkeleton } from '@/components/States';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatRelative } from '@/lib/format';
import { passwordRule } from './AuthPages';
import { useState, type ReactNode } from 'react';

function Row({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-10 gap-y-4 border-b border-border py-8 first:pt-0 lg:grid-cols-[280px_minmax(0,1fr)]">
      <div>
        <h2 className="text-md font-semibold text-fg">{title}</h2>
        <p className="mt-1 text-sm text-fg-2">{description}</p>
      </div>
      <div className="max-w-xl">{children}</div>
    </section>
  );
}

const profileSchema = z.object({ displayName: z.string().trim().min(1, 'Enter a name').max(80) });
const passwordSchema = z
  .object({ currentPassword: z.string().min(1, 'Enter your current password'), newPassword: passwordRule, confirm: z.string() })
  .refine((v) => v.newPassword === v.confirm, { path: ['confirm'], message: 'Passwords do not match' })
  .refine((v) => v.newPassword !== v.currentPassword, { path: ['newPassword'], message: 'Choose a different password' });

export function SettingsPage() {
  const { user, setUser, applySession, logout } = useAuth();
  const qc = useQueryClient();
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);

  const profile = useForm<z.infer<typeof profileSchema>>({ resolver: zodResolver(profileSchema), defaultValues: { displayName: user?.displayName ?? '' } });
  useEffect(() => profile.reset({ displayName: user?.displayName ?? '' }), [user, profile]);
  const saveProfile = useMutation({
    mutationFn: (v: z.infer<typeof profileSchema>) => api.updateProfile(v.displayName),
    onSuccess: (u) => {
      setUser(u);
      toast.success('Profile updated');
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const pw = useForm<z.infer<typeof passwordSchema>>({ resolver: zodResolver(passwordSchema), defaultValues: { currentPassword: '', newPassword: '', confirm: '' } });
  const changePassword = useMutation({
    mutationFn: (v: z.infer<typeof passwordSchema>) => api.changePassword(v.currentPassword, v.newPassword),
    onSuccess: (auth) => {
      applySession(auth);
      pw.reset();
      void qc.invalidateQueries({ queryKey: ['sessions'] });
      toast.success('Password changed. Other sessions were signed out.');
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'INVALID_CREDENTIALS') pw.setError('currentPassword', { message: e.message });
      else toast.error((e as Error).message);
    },
  });

  const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });
  const logoutAll = useMutation({
    mutationFn: api.logoutAll,
    onSuccess: () => void logout(),
    onError: (e) => toast.error((e as Error).message),
  });

  if (!user) return null;
  return (
    <>
      <PageHeader title="Settings" />

      <Row title="Profile" description="How you appear in TaskFlow.">
        <form className="flex flex-col gap-4" onSubmit={profile.handleSubmit((v) => saveProfile.mutate(v))} noValidate>
          <Field id="displayName" label="Display name" error={profile.formState.errors.displayName?.message}>
            <Input id="displayName" {...profile.register('displayName')} />
          </Field>
          <dl className="grid grid-cols-[120px_1fr] gap-y-1.5 text-sm">
            <dt className="text-fg-2">Email</dt>
            <dd className="text-fg">{user.email}</dd>
            <dt className="text-fg-2">Role</dt>
            <dd className="font-mono text-xs text-fg">{user.role}</dd>
            <dt className="text-fg-2">Member since</dt>
            <dd className="text-fg">{formatDateTime(user.createdAt)}</dd>
          </dl>
          <div>
            <Button type="submit" disabled={!profile.formState.isDirty || saveProfile.isPending}>
              {saveProfile.isPending ? 'Saving…' : 'Save profile'}
            </Button>
          </div>
        </form>
      </Row>

      <Row title="Appearance" description="Stored in this browser. System follows your operating system setting.">
        <ThemeToggle showLabels />
      </Row>

      <Row title="Password" description="Changing your password signs out every other session.">
        <form className="flex flex-col gap-4" onSubmit={pw.handleSubmit((v) => changePassword.mutate(v))} noValidate>
          <Field id="currentPassword" label="Current password" error={pw.formState.errors.currentPassword?.message}>
            <Input id="currentPassword" type="password" autoComplete="current-password" {...pw.register('currentPassword')} />
          </Field>
          <Field id="newPassword" label="New password" error={pw.formState.errors.newPassword?.message} hint="10–72 characters with a letter and a digit.">
            <Input id="newPassword" type="password" autoComplete="new-password" {...pw.register('newPassword')} />
          </Field>
          <Field id="confirmPassword" label="Confirm new password" error={pw.formState.errors.confirm?.message}>
            <Input id="confirmPassword" type="password" autoComplete="new-password" {...pw.register('confirm')} />
          </Field>
          <div>
            <Button type="submit" disabled={changePassword.isPending}>
              {changePassword.isPending ? 'Changing…' : 'Change password'}
            </Button>
          </div>
        </form>
      </Row>

      <Row title="Sessions" description="Each sign-in creates a session backed by a rotating refresh token.">
        {sessions.error ? (
          <ErrorState error={sessions.error} />
        ) : !sessions.data ? (
          <LoadingSkeleton rows={2} />
        ) : (
          <>
            <SectionHeading title={`${sessions.data.data.length} active`} />
            <ul className="flex flex-col divide-y divide-border/70 border-y border-border/70">
              {sessions.data.data.map((s) => (
                <li key={s.familyId} className="flex items-center justify-between gap-4 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="truncate text-fg" title={s.userAgent ?? undefined}>
                      {s.userAgent ? s.userAgent.slice(0, 70) : 'Unknown client'}
                    </p>
                    <p className="text-xs text-fg-3">
                      Signed in {formatRelative(s.createdAt)} · last refreshed {formatRelative(s.lastUsedAt)}
                    </p>
                  </div>
                  {s.current ? <span className="shrink-0 font-mono text-2xs uppercase text-accent">This browser</span> : null}
                </li>
              ))}
            </ul>
            <Button variant="danger" className="mt-4" onClick={() => setConfirmLogoutAll(true)}>
              Sign out everywhere
            </Button>
          </>
        )}
      </Row>

      <ConfirmDialog
        open={confirmLogoutAll}
        onOpenChange={setConfirmLogoutAll}
        title="Sign out of every session?"
        description="All refresh tokens are revoked, including this browser's. Access tokens already issued stay valid until they expire (at most 15 minutes)."
        confirmLabel="Sign out everywhere"
        destructive
        pending={logoutAll.isPending}
        onConfirm={() => logoutAll.mutate()}
      />
    </>
  );
}
