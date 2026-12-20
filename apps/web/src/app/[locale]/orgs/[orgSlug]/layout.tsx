// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { notFound, redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { SidebarShell } from '@/components/AppShell';
import type { SideNavSection } from '@/components/SideNav';
import { getMe } from '@/lib/registry';
import { orgApi } from '@/lib/orgApi';
import { SupportBanner } from '@/components/SupportBanner';
import { ReadOnly } from '@/components/ReadOnly';

/** ORG-15: `/orgs/:orgSlug/…`, next to the workspace routes. */
export default async function OrgLayout(props: {
  children: React.ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  const t = await getTranslations('OrgLayout');
  const s = await getTranslations('Shell');
  const format = await getFormatter();
  const { orgSlug } = await props.params;
  const me = await getMe();
  if (!me) redirect('/auth/login');
  const member = me.organizations.find((o) => o.slug === orgSlug);
  // INST-20: an instance admin with an active support grant reads the organization as its
  // admins would, and changes nothing. Org admins see who has such access.
  const home =
    member?.role === 'org_admin' || (!member && me.user.isInstanceAdmin)
      ? await orgApi.home(orgSlug, { limit: '1' }).catch(() => null)
      : null;
  const supportMode = !member && !!home?.support;
  if (!member && !supportMode) notFound();
  const org = member ?? { slug: home!.slug, name: home!.name, role: null };
  const base = `/orgs/${org.slug}`;
  const admin = org.role === 'org_admin';
  // Pages for org admins; read-only through support access.
  const manage = admin || supportMode;
  // PPL-08: auditors read the audit log and the people directory.
  const reader = manage || org.role === 'org_auditor';
  // PPL-08: billing members read plan and usage.
  const billing = reader || org.role === 'org_billing';
  const myGrant = supportMode
    ? home?.supportAccess?.find((g) => g.admin === me.user.email)
    : undefined;

  type Item = SideNavSection['items'][number];
  const when = (ok: boolean, item: Item) => (ok ? [item] : []);

  return (
    <SidebarShell
      context={{ kind: 'org', slug: org.slug, name: org.name }}
      me={me}
      sections={[
        {
          title: s('sectionOrganization'),
          items: [
            { href: base, label: t('overview'), icon: 'overview', exact: true },
            { href: `${base}/catalog`, label: t('catalog'), icon: 'catalog' },
            ...when(reader, { href: `${base}/audit`, label: t('audit'), icon: 'audit' }),
            ...when(reader, { href: `${base}/people`, label: t('people'), icon: 'people' }),
            { href: `${base}/members`, label: t('members'), icon: 'members' },
            ...when(billing, { href: `${base}/usage`, label: t('usage'), icon: 'usage' }),
            ...when(reader, { href: `${base}/policies`, label: t('policies'), icon: 'policies' }),
          ],
        },
        ...(manage
          ? [
              {
                title: s('sectionManage'),
                items: [
                  { href: `${base}/keys`, label: t('keys'), icon: 'keys' },
                  { href: `${base}/sso`, label: t('sso'), icon: 'sso' },
                  { href: `${base}/provisioning`, label: t('provisioning'), icon: 'provisioning' },
                  { href: `${base}/integrations`, label: t('integrations'), icon: 'integrations' },
                  { href: `${base}/settings`, label: t('settings'), icon: 'settings' },
                ] satisfies Item[],
              },
            ]
          : []),
      ]}
      banners={
        <>
          {admin && <SupportBanner grants={home?.supportAccess} />}
          {supportMode && (
            <div role="status" className="bg-blue-50 px-4 py-2 text-sm text-blue-900 md:px-8">
              {myGrant
                ? t('supportView', { until: format.dateTime(new Date(myGrant.expiresAt), 'short') })
                : t('supportViewShort')}
            </div>
          )}
        </>
      }
    >
      <ReadOnly reason={supportMode ? t('supportReadOnly') : null}>
        <div className="mx-auto max-w-6xl space-y-6 p-6 md:p-8">{props.children}</div>
      </ReadOnly>
    </SidebarShell>
  );
}
