// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { KeyRound, Lock, Mail, ShieldCheck } from 'lucide-react';
import { ActionForm } from '@/components/ActionForm';
import { Switch } from '@/components/ui/switch';
import { adminApi } from '@/lib/adminApi';
import { saveSettingAction } from '../actions';
import { SettingSource } from '../SettingSource';

const input = 'block w-full rounded-lg border px-3 py-2 text-sm font-normal';
const card = 'rounded-2xl border bg-card shadow-sm';

function GithubMark() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="size-[18px]" aria-hidden>
      <path d="M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.7c-2.8.6-3.4-1.3-3.4-1.3-.5-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.9.8.1-.6.3-1.1.6-1.3-2.2-.3-4.6-1.1-4.6-5 0-1.1.4-2 1-2.7-.1-.3-.4-1.3.1-2.7 0 0 .8-.3 2.8 1a9.6 9.6 0 0 1 5 0c1.9-1.3 2.8-1 2.8-1 .5 1.4.2 2.4.1 2.7.6.7 1 1.6 1 2.7 0 3.9-2.4 4.7-4.6 5 .4.3.7.9.7 1.9V21c0 .3.2.6.7.5A10 10 0 0 0 12 2Z" />
    </svg>
  );
}

/** A number field with its unit beside it. */
function UnitInput({
  label,
  unit,
  ...props
}: { label: string; unit: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block space-y-1.5 text-sm font-medium">
      <span>{label}</span>
      <span className="flex overflow-hidden rounded-lg border border-input bg-card focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
        <input
          type="number"
          {...props}
          className="min-w-0 flex-1 !rounded-none !border-0 bg-transparent px-3 py-2 text-sm font-normal !shadow-none"
        />
        <span className="flex items-center border-l bg-muted px-3 text-sm font-normal text-muted-foreground">
          {unit}
        </span>
      </span>
    </label>
  );
}

/** INST-13: sign-in methods for the whole instance. */
export default async function AdminAuthPage() {
  const t = await getTranslations('AdminSettings');
  const { auth, tenancy } = await adminApi.settings();
  const creation = tenancy?.value.creation ?? 'anyone';
  const v = auth.value;
  const locked = new Set<string>(auth.locked ?? []);
  const devLogin = auth.allowedMethods.includes('dev');

  // A locked switch is disabled, so the form posts it as off, as the registry requires.
  const method = (
    name: 'email' | 'github' | 'oidc' | 'saml',
    icon: ReactNode,
    label: string,
    hint: string,
    on: boolean | undefined,
    extra?: ReactNode
  ) => {
    const isLocked = locked.has(name);
    return (
      <div className="space-y-4 border-b px-5 py-4 last:border-b-0">
        <label className="flex cursor-pointer items-center gap-4">
          <span
            className={`flex size-10 shrink-0 items-center justify-center rounded-xl border ${isLocked ? 'bg-muted text-muted-foreground' : 'bg-accent text-accent-foreground'}`}
          >
            {icon}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className={`font-medium ${isLocked ? 'text-muted-foreground' : ''}`}>
                {label}
              </span>
              {isLocked && (
                <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  <Lock className="size-3" aria-hidden />
                  {t('authLocked')}
                </span>
              )}
            </span>
            <span className="mt-0.5 block text-sm text-muted-foreground">{hint}</span>
          </span>
          <Switch
            name={name}
            aria-label={label}
            defaultChecked={!isLocked && (on ?? true)}
            disabled={isLocked}
          />
        </label>
        {extra}
      </div>
    );
  };

  return (
    <div className="max-w-4xl space-y-8">
      <div className="space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight">{t('authTitle')}</h1>
        <p className="max-w-2xl text-muted-foreground">{t('authDescription')}</p>
        <SettingSource settingKey="auth" source={auth.source} />
        {auth.methodsFromEnvironment && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {t('authFromEnvironment', { methods: auth.allowedMethods.join(', ') })}
          </p>
        )}
      </div>

      <ActionForm
        action={saveSettingAction.bind(null, 'auth')}
        submitLabel={t('save')}
        className="space-y-6"
      >
        <section className={card}>
          <h2 className="border-b px-5 py-4 text-base font-semibold">{t('authMethodsHeading')}</h2>
          {method(
            'email',
            <Mail className="size-[18px]" />,
            t('authEmail'),
            t('authEmailHint'),
            v.email?.enabled
          )}
          {method(
            'github',
            <GithubMark />,
            t('authGithub'),
            t('authGithubHint'),
            v.github?.enabled,
            <div className="grid gap-3 rounded-xl bg-muted/60 p-4 sm:ml-14 sm:grid-cols-2">
              <label className="block space-y-1.5 text-sm font-medium">
                <span>{t('githubClientId')}</span>
                <input
                  name="githubClientId"
                  defaultValue={v.github?.clientId}
                  className={`${input} font-mono`}
                />
              </label>
              <label className="block space-y-1.5 text-sm font-medium">
                <span>{t('githubClientSecret')}</span>
                <input
                  name="githubClientSecret"
                  type="password"
                  autoComplete="off"
                  placeholder={
                    v.github?.clientSecret ? t('keepSecret', { masked: v.github.clientSecret }) : ''
                  }
                  className={input}
                />
              </label>
              <p className="text-xs text-muted-foreground sm:col-span-2">{t('githubHint')}</p>
            </div>
          )}
          {method(
            'oidc',
            <KeyRound className="size-[18px]" />,
            t('authOidc'),
            t('authOidcHint'),
            v.oidc?.enabled
          )}
          {method(
            'saml',
            <ShieldCheck className="size-[18px]" />,
            t('authSaml'),
            t('authSamlHint'),
            v.saml?.enabled
          )}
          {devLogin && (
            <div className="flex items-center gap-4 rounded-b-2xl bg-muted/50 px-5 py-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card text-muted-foreground">
                <Lock className="size-[18px]" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-foreground/80">{t('authDev')}</span>
                <span className="mt-0.5 block text-sm text-muted-foreground">
                  {t('authDevHint')}
                </span>
              </span>
              <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800">
                {t('authDevOn')}
              </span>
            </div>
          )}
        </section>

        {/* SES-01: organizations can only shorten these (POL-07). */}
        <section className={`${card} space-y-4 p-5`}>
          <div>
            <h2 className="text-base font-semibold">{t('sessionLegend')}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{t('sessionHint')}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <UnitInput
              label={t('sessionMaxDays')}
              unit={t('unitDays')}
              name="sessionMaxDays"
              min={1}
              max={365}
              defaultValue={v.session?.maxDays ?? 30}
            />
            <UnitInput
              label={t('sessionIdleMinutes')}
              unit={t('unitMinutes')}
              name="sessionIdleMinutes"
              min={5}
              max={129600}
              defaultValue={v.session?.idleMinutes ?? ''}
              placeholder={t('noIdleLimit')}
            />
          </div>
        </section>
      </ActionForm>

      {/* TLC-08: who may create organizations and standalone workspaces. */}
      <section className={`${card} space-y-4 p-5`}>
        <div>
          <h2 className="text-base font-semibold">{t('tenancyTitle')}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('tenancyDescription')}</p>
        </div>
        {tenancy && <SettingSource settingKey="tenancy" source={tenancy.source} />}
        <ActionForm
          action={saveSettingAction.bind(null, 'tenancy')}
          submitLabel={t('save')}
          className="space-y-4"
        >
          <div className="grid gap-3 md:grid-cols-3">
            {(['anyone', 'verified_domains', 'instance_admins'] as const).map((value) => (
              <label
                key={value}
                className="flex cursor-pointer items-start gap-3 rounded-xl border-[1.5px] p-4 text-sm transition-colors hover:border-primary/40 has-[:checked]:border-primary has-[:checked]:bg-accent"
              >
                <input
                  type="radio"
                  name="creation"
                  value={value}
                  defaultChecked={creation === value}
                  className="mt-0.5 size-4 shrink-0"
                />
                <span className="font-medium leading-snug">{t(`tenancy_${value}`)}</span>
              </label>
            ))}
          </div>
          <label className="block space-y-1.5 text-sm font-medium">
            <span>{t('tenancyAllowedDomains')}</span>
            <input
              name="allowedDomains"
              defaultValue={(tenancy?.value.allowedDomains ?? []).join(', ')}
              placeholder="acme.com, acme.co.uk"
              className={input}
            />
          </label>
        </ActionForm>
      </section>
    </div>
  );
}
