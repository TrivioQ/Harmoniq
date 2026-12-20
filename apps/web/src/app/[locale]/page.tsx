// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { redirect } from 'next/navigation';
import { Link } from '@/i18n/routing';
import { ActionForm } from '@/components/ActionForm';
import { createWorkspaceAction } from './w/[workspaceSlug]/actions';
import { createOrgAction } from './orgs/actions';
import {
  acceptTransferAction,
  cancelTransferAction,
  restoreWorkspaceAction,
} from './lifecycleActions';
import { authedFetch } from '@/lib/registry';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getMe } from '@/lib/registry';
import { Breadcrumbs, ThemeMenu, UserMenu } from '@/components/AppShell';
import { Building2, ChevronRight } from 'lucide-react';

export default async function WorkspaceSelector() {
  const t = await getTranslations('WorkspaceSelector');
  const format = await getFormatter();
  const me = await getMe();
  if (!me) redirect('/auth/login');
  const { workspaces, organizations } = me;
  const deleted = me.deletedWorkspaces ?? [];
  // TLC-06: handovers waiting for you.
  const transfers = await authedFetch<{
    incoming: Array<{
      id: string;
      from: string | null;
      expiresAt: string;
      workspace?: { slug: string; name: string } | null;
      organization?: { slug: string; name: string } | null;
    }>;
  }>('/api/transfers').catch(() => ({ incoming: [] }));

  return (
    <div className="flex flex-col min-h-screen">
      <header className="glass sticky top-0 z-50 border-b">
        <div className="mx-auto flex h-14 max-w-4xl items-center gap-3 px-4 md:px-8">
          <div className="flex-1 min-w-0">
            <Breadcrumbs context={{ kind: 'admin' }} />
          </div>
          <ThemeMenu />
          <UserMenu me={me} />
        </div>
      </header>
      <main className="w-full max-w-4xl mx-auto space-y-10 p-6 md:p-10 md:pt-14">
        <div>
          <h1 className="text-4xl font-semibold tracking-tight">
            <span className="gradient-text">{t('title')}</span>
          </h1>
          <p className="text-muted-foreground mt-3 text-lg">{t('description')}</p>
        </div>

        {organizations.length > 0 && (
          <div className="space-y-2">
            <h2 className="text-sm font-medium text-muted-foreground">{t('organizations')}</h2>
            <div className="grid gap-2 sm:grid-cols-2">
              {organizations.map((org) => (
                <Link key={org.slug} href={`/orgs/${org.slug}`}>
                  <div className="flex items-center gap-3 p-4 border rounded-xl bg-card shadow-sm">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                      <Building2 className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="font-medium truncate">{org.name}</h3>
                      <p className="text-xs text-muted-foreground">
                        {org.role === 'org_admin' ? t('orgAdmin') : t('orgMember')}
                      </p>
                    </div>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </div>
                </Link>
              ))}
            </div>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          {workspaces.map((ws) => (
            <Link key={ws.slug} href={`/w/${ws.slug}`}>
              <div className="flex items-center gap-4 p-5 border rounded-xl bg-card cursor-pointer shadow-sm">
                <span className="brand-tile flex size-11 shrink-0 items-center justify-center rounded-xl text-lg font-semibold">
                  {ws.name.slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="font-medium text-lg truncate">{ws.name}</h3>
                  <p className="text-sm text-muted-foreground truncate">
                    {ws.slug}
                    {ws.organization &&
                      ` · ${organizations.find((o) => o.slug === ws.organization)?.name ?? ws.organization}`}
                  </p>
                </div>
                <ChevronRight className="size-5 text-muted-foreground" />
              </div>
            </Link>
          ))}
          {workspaces.length === 0 && (
            <div className="sm:col-span-2 p-10 border-2 border-dashed rounded-2xl text-center bg-card/50">
              <p className="text-muted-foreground">{t('noWorkspaces')}</p>
            </div>
          )}
        </div>

        {transfers.incoming.length > 0 && (
          <div className="space-y-2">
            <h2 className="text-sm font-medium text-muted-foreground">{t('transfers')}</h2>
            <ul className="rounded-xl border bg-card divide-y">
              {transfers.incoming.map((tr) => (
                <li key={tr.id} className="p-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm">
                    {t(tr.organization ? 'transferOrg' : 'transferWorkspace', {
                      from: tr.from ?? '?',
                      name: tr.workspace?.name ?? tr.organization?.name ?? '?',
                    })}
                    <div className="text-xs text-muted-foreground">
                      {t('transferExpires', {
                        date: format.dateTime(new Date(tr.expiresAt), 'short'),
                      })}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <ActionForm
                      action={acceptTransferAction.bind(null, tr.id)}
                      submitLabel={t('accept')}
                    />
                    <ActionForm
                      action={cancelTransferAction.bind(null, tr.id)}
                      submitLabel={t('decline')}
                      variant="outline"
                    />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {deleted.length > 0 && (
          <div className="space-y-2">
            <h2 className="text-sm font-medium text-muted-foreground">{t('recentlyDeleted')}</h2>
            <ul className="rounded-xl border bg-card divide-y">
              {deleted.map((ws) => (
                <li key={ws.slug} className="p-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium">{ws.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {ws.purgeAfter
                        ? t('purgedOn', { date: format.dateTime(new Date(ws.purgeAfter), 'short') })
                        : ws.slug}
                    </div>
                  </div>
                  <ActionForm
                    action={restoreWorkspaceAction.bind(null, ws.slug)}
                    submitLabel={t('restore')}
                    variant="outline"
                  />
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="rounded-2xl border bg-card p-6 space-y-3 shadow-sm">
          <h2 className="font-semibold">{t('createWorkspace')}</h2>
          <ActionForm
            action={createWorkspaceAction}
            submitLabel={t('create')}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              name="name"
              required
              placeholder="Acme Corp"
              aria-label={t('name')}
              className="rounded-lg border px-3 py-2 text-sm"
            />
            <input
              name="slug"
              required
              pattern="[a-z0-9]([a-z0-9-]*[a-z0-9])?"
              placeholder="acme-corp"
              aria-label={t('slug')}
              className="rounded-lg border px-3 py-2 text-sm font-mono"
            />
            <label className="flex basis-full items-center gap-2 text-sm text-muted-foreground">
              <input type="checkbox" name="defaultHostApp" defaultChecked />
              {t('defaultHostApp')}
            </label>
          </ActionForm>
        </div>

        <details className="rounded-2xl border bg-card p-6 shadow-sm">
          <summary className="cursor-pointer font-semibold">{t('createOrg')}</summary>
          <p className="text-sm text-muted-foreground mt-2">{t('createOrgHint')}</p>
          <ActionForm
            action={createOrgAction}
            submitLabel={t('create')}
            className="flex flex-wrap items-center gap-2 mt-3"
          >
            <input
              name="name"
              required
              placeholder="Acme"
              aria-label={t('name')}
              className="rounded-lg border px-3 py-2 text-sm"
            />
            <input
              name="slug"
              required
              pattern="[a-z0-9]([a-z0-9-]*[a-z0-9])?"
              placeholder="acme"
              aria-label={t('slug')}
              className="rounded-lg border px-3 py-2 text-sm font-mono"
            />
          </ActionForm>
        </details>
      </main>
    </div>
  );
}
