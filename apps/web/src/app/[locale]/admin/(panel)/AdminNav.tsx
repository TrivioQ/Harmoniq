// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

'use client';

import {
  Activity,
  ArrowLeft,
  Boxes,
  Building2,
  ChartLine,
  Database,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  LockKeyhole,
  Mail,
  Megaphone,
  Palette,
  ScrollText,
  ShieldCheck,
  ShieldUser,
  SlidersHorizontal,
  Users,
  Vault,
  type LucideIcon,
} from 'lucide-react';
import { Link, usePathname } from '@/i18n/routing';

// INST-31: pages whose changes are for instance owners only are hidden from other roles
// (the registry refuses those changes whatever the panel shows).
type Item = readonly [key: string, href: string, ownerOnly: boolean, icon: LucideIcon];

const GROUPS = [
  [
    'groupMonitor',
    [
      ['dashboard', '/admin', false, LayoutDashboard],
      ['health', '/admin/health', false, Activity],
      ['jobs', '/admin/jobs', false, ListChecks],
    ],
  ],
  [
    'groupTenants',
    [
      ['workspaces', '/admin/workspaces', false, Boxes],
      ['orgs', '/admin/orgs', false, Building2],
      ['users', '/admin/users', false, Users],
      ['admins', '/admin/admins', true, ShieldUser],
      ['usage', '/admin/usage', false, ChartLine],
    ],
  ],
  [
    'groupConfig',
    [
      ['auth', '/admin/auth', true, LockKeyhole],
      ['email', '/admin/email', true, Mail],
      ['storage', '/admin/storage', true, Database],
      ['branding', '/admin/branding', true, Palette],
      ['apiKeys', '/admin/api-keys', true, KeyRound],
      ['encryption', '/admin/encryption', true, Vault],
      ['announcements', '/admin/announcements', true, Megaphone],
      ['settings', '/admin/settings', true, SlidersHorizontal],
    ],
  ],
  [
    'groupSecurity',
    [
      ['security', '/admin/security', false, ShieldCheck],
      ['audit', '/admin/audit', false, ScrollText],
    ],
  ],
] as const satisfies ReadonlyArray<readonly [string, readonly Item[]]>;

type ItemKey = (typeof GROUPS)[number][1][number][0];
type GroupKey = (typeof GROUPS)[number][0];
export type AdminNavLabels = Record<ItemKey | GroupKey | 'exitAdmin' | 'navLabel', string>;

/**
 * The admin sections. `sidebar`: grouped, for the left column on wide screens. `bar`: one
 * row that scrolls sideways, for phones and small tablets.
 */
export function AdminNav({
  labels,
  owner,
  variant = 'sidebar',
}: {
  labels: AdminNavLabels;
  owner: boolean;
  variant?: 'sidebar' | 'bar';
}) {
  // Locale-independent pathname, e.g. "/admin/workspaces".
  const pathname = usePathname();
  const isCurrent = (href: string) =>
    href === '/admin' ? pathname === href : pathname.startsWith(href);
  const groups = GROUPS.map(
    ([group, items]) =>
      [group, (items as readonly Item[]).filter(([, , ownerOnly]) => owner || !ownerOnly)] as const
  ).filter(([, items]) => items.length > 0);

  if (variant === 'bar') {
    return (
      <nav
        aria-label={labels.navLabel}
        className="flex gap-1 overflow-x-auto px-3 pb-2 [scrollbar-width:none]"
      >
        {groups.flatMap(([, items]) =>
          items.map(([key, href, , Icon]) => {
            const current = isCurrent(href);
            return (
              <Link
                key={key}
                href={href}
                aria-current={current ? 'page' : undefined}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
                  current
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <Icon className="size-3.5" aria-hidden />
                {labels[key as ItemKey]}
              </Link>
            );
          })
        )}
      </nav>
    );
  }

  return (
    <>
      <nav aria-label={labels.navLabel} className="flex-1 overflow-y-auto px-3 py-2">
        {groups.map(([group, items]) => (
          <div key={group} className="mb-3">
            <p className="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {labels[group]}
            </p>
            <div className="space-y-0.5">
              {items.map(([key, href, , Icon]) => {
                const current = isCurrent(href);
                return (
                  <Link
                    key={key}
                    href={href}
                    aria-current={current ? 'page' : undefined}
                    className={`flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm transition-colors ${
                      current
                        ? 'bg-accent font-medium text-accent-foreground'
                        : 'text-foreground/75 hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <Icon
                      className={`size-4 ${current ? '' : 'text-muted-foreground'}`}
                      aria-hidden
                    />
                    {labels[key as ItemKey]}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
      <Link
        href="/"
        className="flex items-center gap-2.5 border-t px-6 py-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {labels.exitAdmin}
      </Link>
    </>
  );
}
