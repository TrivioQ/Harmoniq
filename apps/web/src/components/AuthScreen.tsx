// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { getTranslations } from 'next-intl/server';
import type { AuthProviderSummary } from '@harmoniq/core/dist/schemas/AuthSchemas';
import { GitBranch, KeyRound, Layers, ShieldCheck } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { getBranding } from '@/lib/branding';
import { registryFetch } from '@/lib/registry';
import { Button } from '@/components/ui/button';
import { BrandMark } from './BrandMark';
import { ThemeMenu } from './AppShell';

const KNOWN_ERRORS = [
  'invalid_state',
  'access_denied',
  'email_not_verified',
  'invalid_grant',
  'provider_unavailable',
  'dev_login_disabled',
  'invalid_token',
  'invalid_code',
  'other_browser',
  'account_suspended',
  'mfa_expired',
] as const;

const field = 'block w-full rounded-xl border px-3.5 py-2.5 text-sm';
const providerButton =
  'flex h-11 w-full items-center justify-center gap-2.5 rounded-xl border border-input bg-card text-sm font-medium shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground';

async function loadProviders(): Promise<AuthProviderSummary[] | null> {
  try {
    return (await registryFetch<{ providers: AuthProviderSummary[] }>('/api/auth/providers'))
      .providers;
  } catch {
    return null;
  }
}

function Divider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 text-xs uppercase text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      {label}
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/**
 * Sign in and sign up. Both use the same methods: an account is created the first time
 * someone signs in, so signing up is signing in with different words around it.
 */
export async function AuthScreen({
  mode,
  error,
  sent,
  sentTo,
}: {
  mode: 'signin' | 'signup';
  error?: string;
  sent?: string;
  sentTo?: string;
}) {
  const t = await getTranslations('LoginPage');
  const su = await getTranslations('SignUpPage');
  const providers = await loadProviders();
  const { name } = await getBranding();
  const signup = mode === 'signup';

  const errorKey = KNOWN_ERRORS.find((e) => e === error);
  const redirectProviders = providers?.filter((p) => p.kind === 'redirect') ?? [];
  const devLogin = providers?.some((p) => p.kind === 'dev');
  const emailLogin = providers?.some((p) => p.kind === 'email');
  const features = [
    [Layers, t('feature1')],
    [GitBranch, t('feature2')],
    [ShieldCheck, t('feature3')],
  ] as const;

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="flex flex-col p-6 md:p-10">
        <div className="flex items-center justify-between">
          <BrandMark />
          <ThemeMenu />
        </div>

        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-sm space-y-6">
            <div className="space-y-2">
              <h1 className="text-3xl font-semibold tracking-tight">
                {signup ? su('title', { name }) : t('title', { name })}
              </h1>
              <p className="text-muted-foreground">
                {signup ? su('description') : t('description')}
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
              >
                {errorKey ? t(`errors.${errorKey}`) : t('errors.generic')}
              </div>
            )}
            {providers === null && (
              <div
                role="alert"
                className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800"
              >
                {t('registryUnavailable')}
              </div>
            )}

            {redirectProviders.length > 0 && (
              <div className="space-y-2.5">
                {redirectProviders.map((provider) => (
                  // Plain anchor: a full-page navigation to a route handler, not a page.
                  <a
                    key={provider.id}
                    href={`/api/auth/login/${provider.id}`}
                    className={providerButton}
                  >
                    <KeyRound className="size-4 text-muted-foreground" aria-hidden />
                    {signup
                      ? su('continueWith', { provider: provider.displayName })
                      : t('continueWith', { provider: provider.displayName })}
                  </a>
                ))}
              </div>
            )}

            {emailLogin && (
              <>
                {redirectProviders.length > 0 && <Divider label={t('or')} />}
                {sent ? (
                  <div className="space-y-3">
                    <p
                      role="status"
                      className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-800"
                    >
                      {t('emailSent', { email: sentTo ?? '' })}
                    </p>
                    <form action="/api/auth/email/code" method="post" className="space-y-2">
                      <input type="hidden" name="email" value={sentTo ?? ''} />
                      <label className="block text-sm font-medium" htmlFor="code">
                        {t('codeLabel')}
                      </label>
                      <input
                        id="code"
                        name="code"
                        required
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{6}"
                        maxLength={6}
                        className={`${field} text-center font-mono text-lg tracking-[0.5em]`}
                      />
                      <Button type="submit" className="h-11 w-full rounded-xl">
                        {t('codeSubmit')}
                      </Button>
                    </form>
                  </div>
                ) : (
                  <form action="/api/auth/email/request" method="post" className="space-y-2">
                    <label className="block text-sm font-medium" htmlFor="email">
                      {t('emailLabel')}
                    </label>
                    <input
                      id="email"
                      name="email"
                      type="email"
                      required
                      autoComplete="email"
                      placeholder="you@example.com"
                      className={field}
                    />
                    <Button type="submit" className="h-11 w-full rounded-xl">
                      {signup ? su('emailSubmit') : t('emailSubmit')}
                    </Button>
                    {signup && <p className="text-xs text-muted-foreground">{su('emailHint')}</p>}
                  </form>
                )}
              </>
            )}

            {/* SSO-01: enterprise single sign-on, found by the email's domain. */}
            <Divider label={t('or')} />
            <form action="/api/auth/sso" method="get" className="space-y-2">
              <label htmlFor="sso-email" className="block text-sm font-medium">
                {t('ssoLabel')}
              </label>
              <input
                id="sso-email"
                name="email"
                type="email"
                required
                placeholder="you@company.com"
                className={field}
              />
              <Button type="submit" variant="outline" className="h-11 w-full rounded-xl">
                {signup ? su('ssoSubmit') : t('ssoSubmit')}
              </Button>
            </form>

            {devLogin && (
              <form
                action="/api/auth/dev"
                method="post"
                className="space-y-2 rounded-xl border border-dashed p-4"
              >
                <label className="block text-sm font-medium" htmlFor="dev-email">
                  {t('devLogin')}
                </label>
                <input
                  id="dev-email"
                  name="email"
                  type="email"
                  required
                  placeholder="you@example.com"
                  className={field}
                />
                <Button type="submit" className="h-10 w-full rounded-xl" variant="outline">
                  {t('devLoginSubmit')}
                </Button>
                <p className="text-xs text-muted-foreground">{t('devLoginHint')}</p>
              </form>
            )}

            {providers?.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('noProviders')}</p>
            )}

            <p className="text-center text-sm text-muted-foreground">
              {signup ? su('haveAccount') : t('newHere', { name })}{' '}
              <Link
                href={signup ? '/auth/login' : '/auth/signup'}
                className="font-medium text-primary hover:underline"
              >
                {signup ? su('signIn') : t('createAccount')}
              </Link>
            </p>
          </div>
        </div>
      </div>

      <aside className="m-4 hidden flex-col items-center justify-center gap-10 rounded-3xl border bg-accent p-12 lg:flex">
        <div className="max-w-md space-y-3 text-center">
          <h2 className="text-3xl font-semibold leading-tight tracking-tight text-accent-foreground">
            {t('heroTitle')}
          </h2>
          <p className="text-lg/relaxed text-foreground/75">{t('heroBody')}</p>
        </div>
        <ul className="w-full max-w-md space-y-3">
          {features.map(([Icon, text]) => (
            <li
              key={text}
              className="flex items-center gap-4 rounded-2xl border bg-card p-4 text-sm font-medium shadow-sm"
            >
              <span className="brand-tile flex size-10 shrink-0 items-center justify-center rounded-xl">
                <Icon className="size-5" aria-hidden />
              </span>
              {text}
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
