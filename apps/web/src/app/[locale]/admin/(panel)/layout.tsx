// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ShieldCheck } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { getMe } from '@/lib/registry';
import { getBranding } from '@/lib/branding';
import { AdminNav, type AdminNavLabels } from './AdminNav';
import { ContextSwitcher, ThemeMenu, UserMenu } from '@/components/AppShell';

// INST-05/06: the panel is only for instance admins. Workspace owners get a 404, not a
// hint that the page exists. The registry enforces the same rule on every admin API.
export default async function AdminPanelLayout({ children }: { children: React.ReactNode }) {
  const me = await getMe();
  if (!me) redirect('/auth/login');
  if (!me.user.isInstanceAdmin) notFound();

  const t = await getTranslations('AdminLayout');
  const { name } = await getBranding();
  const owner = (me.instanceAdmin?.capabilities ?? ['owner']).includes('owner');
  const labels: AdminNavLabels = {
    dashboard: t('dashboard'),
    health: t('health'),
    jobs: t('jobs'),
    announcements: t('announcements'),
    security: t('security'),
    workspaces: t('workspaces'),
    orgs: t('orgs'),
    usage: t('usage'),
    users: t('users'),
    admins: t('admins'),
    storage: t('storage'),
    email: t('email'),
    auth: t('auth'),
    branding: t('branding'),
    settings: t('settings'),
    apiKeys: t('apiKeys'),
    encryption: t('encryption'),
    audit: t('audit'),
    groupMonitor: t('groupMonitor'),
    groupTenants: t('groupTenants'),
    groupConfig: t('groupConfig'),
    groupSecurity: t('groupSecurity'),
    exitAdmin: t('exitAdmin'),
    navLabel: t('navLabel'),
  };

  const brand = (
    <Link href="/admin" className="flex min-w-0 items-center gap-3">
      <span className="brand-tile flex size-8 shrink-0 items-center justify-center rounded-lg">
        <ShieldCheck className="size-4" />
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate text-sm font-semibold tracking-tight">{name}</span>
        <span className="truncate text-xs text-muted-foreground">{t('subtitle')}</span>
      </span>
    </Link>
  );

  return (
    <div className="flex min-h-screen md:h-screen">
      <aside className="hidden w-64 shrink-0 flex-col border-r bg-card/70 backdrop-blur md:flex">
        <div className="flex h-16 items-center border-b px-5">{brand}</div>
        <AdminNav owner={owner} labels={labels} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col md:overflow-auto">
        {/* TAD-08: the same switcher and user menu as the org and workspace pages. */}
        <header className="glass sticky top-0 z-40 border-b">
          <div className="flex h-14 items-center gap-3 px-4 md:px-8">
            <div className="min-w-0 flex-1 md:hidden">{brand}</div>
            <div className="hidden flex-1 md:block" />
            <ThemeMenu />
            <div className="hidden sm:block">
              <ContextSwitcher me={me} context={{ kind: 'admin' }} />
            </div>
            <UserMenu me={me} />
          </div>
          <div className="md:hidden">
            <AdminNav owner={owner} labels={labels} variant="bar" />
          </div>
        </header>
        <main className="flex-1 p-4 md:p-8">
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>
      </div>
    </div>
  );
}
