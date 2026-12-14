import { useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';

const passwordRule = z
  .string()
  .min(10, 'At least 10 characters')
  .max(72, 'At most 72 characters')
  .refine((v) => /[a-z]/i.test(v) && /\d/.test(v), 'Include at least one letter and one digit');

const loginSchema = z.object({ email: z.string().trim().email('Enter a valid email address'), password: z.string().min(1, 'Enter your password') });
const registerSchema = z
  .object({
    displayName: z.string().trim().min(1, 'Enter your name').max(80),
    email: z.string().trim().email('Enter a valid email address'),
    password: passwordRule,
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Passwords do not match' });

function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center bg-bg px-4 py-12">
      <div className="w-full max-w-[360px]">
        <div className="mb-8 flex items-center gap-2">
          <svg viewBox="0 0 32 32" className="size-6" aria-hidden>
            <rect width="32" height="32" rx="7" fill="var(--elevated)" />
            <path d="M9 10h14M16 10v12M11 16h3M18 22h4" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <span className="text-md font-semibold tracking-tight text-fg">TaskFlow</span>
        </div>
        <h1 className="text-xl font-semibold tracking-tight text-fg">{title}</h1>
        <p className="mt-1 text-sm text-fg-2">{subtitle}</p>
        <div className="mt-6">{children}</div>
        <p className="mt-6 text-sm text-fg-2">{footer}</p>
      </div>
    </div>
  );
}

function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-md border border-error/40 bg-error-soft px-3 py-2 text-sm text-error">
      {error}
    </div>
  );
}

function describe(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'RATE_LIMITED') return 'Too many attempts. Wait a few minutes and try again.';
    return err.message;
  }
  return 'Could not reach the server. Check that the stack is running.';
}

export function LoginPage() {
  const { login, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<z.infer<typeof loginSchema>>({ resolver: zodResolver(loginSchema) });
  const from = (location.state as { from?: string } | null)?.from ?? '/';

  if (status === 'authenticated') return <Navigate to={from} replace />;

  const onSubmit = handleSubmit(async (v) => {
    setError(null);
    try {
      await login(v.email, v.password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(describe(err));
    }
  });

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Submit and monitor background jobs."
      footer={
        <>
          No account?{' '}
          <Link to="/register" className="text-accent hover:underline">
            Create one
          </Link>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => void onSubmit(e)} noValidate>
        <FormError error={error} />
        <Field id="email" label="Email" error={formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" autoFocus aria-invalid={Boolean(formState.errors.email)} {...register('email')} />
        </Field>
        <Field id="password" label="Password" error={formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="current-password" aria-invalid={Boolean(formState.errors.password)} {...register('password')} />
        </Field>
        <Button type="submit" variant="primary" className="mt-1 h-9" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const { register: signUp, status } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<z.infer<typeof registerSchema>>({ resolver: zodResolver(registerSchema) });

  if (status === 'authenticated') return <Navigate to="/" replace />;

  const onSubmit = handleSubmit(async (v) => {
    setError(null);
    try {
      await signUp(v.email, v.password, v.displayName);
      navigate('/', { replace: true });
    } catch (err) {
      setError(describe(err));
    }
  });

  const e = formState.errors;
  return (
    <AuthLayout
      title="Create account"
      subtitle="Accounts start with the USER role."
      footer={
        <>
          Already registered?{' '}
          <Link to="/login" className="text-accent hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(ev) => void onSubmit(ev)} noValidate>
        <FormError error={error} />
        <Field id="displayName" label="Name" error={e.displayName?.message}>
          <Input id="displayName" autoComplete="name" autoFocus aria-invalid={Boolean(e.displayName)} {...register('displayName')} />
        </Field>
        <Field id="email" label="Email" error={e.email?.message}>
          <Input id="email" type="email" autoComplete="email" aria-invalid={Boolean(e.email)} {...register('email')} />
        </Field>
        <Field id="password" label="Password" error={e.password?.message} hint="10–72 characters with a letter and a digit.">
          <Input id="password" type="password" autoComplete="new-password" aria-invalid={Boolean(e.password)} {...register('password')} />
        </Field>
        <Field id="confirm" label="Confirm password" error={e.confirm?.message}>
          <Input id="confirm" type="password" autoComplete="new-password" aria-invalid={Boolean(e.confirm)} {...register('confirm')} />
        </Field>
        <Button type="submit" variant="primary" className="mt-1 h-9" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? 'Creating account…' : 'Create account'}
        </Button>
      </form>
    </AuthLayout>
  );
}

export { passwordRule };
