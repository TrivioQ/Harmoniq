// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { notFound, redirect } from 'next/navigation';
import { Link } from '@/i18n/routing';
import { SidebarShell, type ShellContext } from '@/components/AppShell';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getMe } from '@/lib/registry';
import { workspaceApi } from '@/lib/workspaceApi';
import { nearLimits } from '@/lib/usage';
import { SupportBanner } from '@/components/SupportBanner';
import { ReadOnly } from '@/components/ReadOnly';

export default async function WorkspaceLayout(props: {
  children: React.ReactNode;
  params: Promise<{ workspaceSlug: string }>;
}) {
  const t = await getTranslations('WorkspaceLayout');
  const s = await getTranslations('Shell');
  const format = await getFormatter();
  const params = await props.params;
  const me = await getMe();
  if (!me) redirect('/auth/login');

  // Membership comes from the registry; non-members get a 404 (no slug probing). Org
  // admins reach their organization's workspaces without a membership (ORG-08).
  const workspace =
    me.workspaces.find((w) => w.slug === params.workspaceSlug) ??
    (await workspaceApi.get(params.workspaceSlug).catch(() => null));
  if (!workspace) notFound();
  // INST-09: from /api/me (`suspended`) or the workspace itself (`suspendedAt`).
  const suspended =
    ('suspended' in workspace && !!workspace.suspended) ||
    ('suspendedAt' in workspace && !!workspace.suspendedAt);

  // PLN-05: admins see quotas at 80% or more on every page (usage is admin-only).
  const role = me.workspaces.find((w) => w.slug === workspace.slug)?.role;
  const near =
    role === 'owner' || role === 'admin'
      ? await workspaceApi
          .usage(workspace.slug, 1)
          .then((u) => nearLimits(u.workspace))
          .catch(() => [])
      : [];

  // INST-20: admins see who has support access to the workspace.
  const support =
    role === 'owner' || role === 'admin'
      ? 'supportAccess' in workspace
        ? workspace.supportAccess
        : await workspaceApi
            .get(workspace.slug)
            .then((w) => w.supportAccess)
            .catch(() => undefined)
      : undefined;

  // INST-20: an instance admin reading through their support grant: read-only.
  const supportMode = 'support' in workspace && !!workspace.support;
  const myGrant =
    supportMode && 'supportAccess' in workspace
      ? workspace.supportAccess?.find((g) => g.admin === me.user.email)
      : undefined;

  // TAD-08: the organization in the breadcrumbs, when you can see it.
  const orgSlug = me.workspaces.find((w) => w.slug === workspace.slug)?.organization;
  const org = orgSlug ? me.organizations.find((o) => o.slug === orgSlug) : undefined;
  const context: ShellContext = {
    kind: 'workspace',
    slug: workspace.slug,
    name: workspace.name,
    ...(org && { org: { slug: org.slug, name: org.name } }),
  };

  // Approvals you could decide now, as a count beside "Approvals".
  const waiting = await workspaceApi
    .approvals(workspace.slug)
    .then((r) => r.requests.filter((a) => a.status === 'pending_approval' && a.canDecide).length)
    .catch(() => 0);
  const base = `/w/${workspace.slug}`;
  const banner = 'px-4 py-2 text-sm md:px-8';

  return (
    <SidebarShell
      context={context}
      me={me}
      sections={[
        {
          title: s('sectionWorkspace'),
          items: [
            { href: base, label: t('overview'), icon: 'overview', exact: true },
            { href: `${base}/modules`, label: t('modules'), icon: 'modules' },
            { href: `${base}/environments`, label: t('environments'), icon: 'environments' },
            { href: `${base}/approvals`, label: t('approvals'), icon: 'approvals', badge: waiting },
            { href: `${base}/scheduled`, label: t('scheduled'), icon: 'scheduled' },
            { href: `${base}/audit`, label: t('audit'), icon: 'audit' },
          ],
        },
        {
          title: s('sectionConfigure'),
          items: [
            { href: `${base}/quickstart`, label: t('quickstart'), icon: 'quickstart' },
            { href: `${base}/settings`, label: t('settings'), icon: 'settings' },
          ],
        },
      ]}
      banners={
        <>
          {near.length > 0 && (
            <div role="status" className={`${banner} bg-amber-50 text-amber-900`}>
              {t('quotaWarning', {
                quotas: near.map((q) => t(`quotaName.${q.quota}`)).join(', '),
              })}{' '}
              <Link href={`${base}/settings`} className="underline">
                {t('quotaDetails')}
              </Link>
            </div>
          )}
          <SupportBanner grants={support} />
          {supportMode && (
            <div role="status" className={`${banner} bg-blue-50 text-blue-900`}>
              {myGrant
                ? t('supportView', { until: format.dateTime(new Date(myGrant.expiresAt), 'short') })
                : t('supportViewShort')}
            </div>
          )}
          {suspended && (
            <div role="status" className={`${banner} bg-amber-50 text-amber-900`}>
              {t('suspended')}
            </div>
          )}
        </>
      }
    >
      <ReadOnly reason={supportMode ? t('supportReadOnly') : null}>{props.children}</ReadOnly>
    </SidebarShell>
  );
}
