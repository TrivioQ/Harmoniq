// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

'use client';

import {
  BookOpen,
  Boxes,
  ChartLine,
  CircleCheck,
  Clock,
  Contact,
  KeyRound,
  Layers,
  LayoutDashboard,
  Library,
  LockKeyhole,
  Plug,
  RefreshCw,
  Scale,
  ScrollText,
  Settings,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Link, usePathname } from '@/i18n/routing';

// Server layouts name the icon; the component itself can't cross to the client.
const ICONS = {
  overview: LayoutDashboard,
  modules: Boxes,
  environments: Layers,
  approvals: CircleCheck,
  scheduled: Clock,
  audit: ScrollText,
  quickstart: BookOpen,
  settings: Settings,
  catalog: Library,
  people: Contact,
  members: Users,
  keys: KeyRound,
  sso: LockKeyhole,
  provisioning: RefreshCw,
  usage: ChartLine,
  policies: Scale,
  integrations: Plug,
} satisfies Record<string, LucideIcon>;

export type SideNavIcon = keyof typeof ICONS;

export interface SideNavItem {
  href: string;
  label: string;
  icon: SideNavIcon;
  /** Match only this exact path (an overview that prefixes every other page). */
  exact?: boolean;
  /** A count shown beside the label (things waiting for you). */
  badge?: number;
}

export interface SideNavSection {
  title: string;
  items: SideNavItem[];
}

/**
 * The page navigation of the organization and workspace shells. `sidebar`: grouped, with
 * labels from `lg` and icons only (a rail) between `md` and `lg`. `bar`: one row of chips
 * that scrolls sideways, for phones.
 */
export function SideNav({
  sections,
  label,
  variant = 'sidebar',
}: {
  sections: SideNavSection[];
  label: string;
  variant?: 'sidebar' | 'bar';
}) {
  const pathname = usePathname();
  const isCurrent = (item: SideNavItem) =>
    item.exact
      ? pathname === item.href
      : pathname === item.href || pathname.startsWith(`${item.href}/`);

  if (variant === 'bar') {
    return (
      <nav
        aria-label={label}
        className="flex gap-1 overflow-x-auto px-3 pb-2 [scrollbar-width:none]"
      >
        {sections.flatMap((s) =>
          s.items.map((item) => {
            const Icon = ICONS[item.icon];
            const current = isCurrent(item);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={current ? 'page' : undefined}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
                  current
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <Icon className="size-3.5" aria-hidden />
                {item.label}
                {!!item.badge && (
                  <span className="rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })
        )}
      </nav>
    );
  }

  return (
    <nav aria-label={label} className="-mx-1 flex-1 overflow-y-auto px-1">
      {sections.map((s) => (
        <div key={s.title} className="mb-3">
          <p className="hidden px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground lg:block">
            {s.title}
          </p>
          <div className="space-y-0.5">
            {s.items.map((item) => {
              const Icon = ICONS[item.icon];
              const current = isCurrent(item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={item.label}
                  aria-current={current ? 'page' : undefined}
                  className={`relative flex items-center justify-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors lg:justify-start lg:py-1.5 ${
                    current
                      ? 'bg-accent font-medium text-accent-foreground'
                      : 'text-foreground/75 hover:bg-muted hover:text-foreground'
                  }`}
                >
                  <Icon
                    className={`size-[18px] shrink-0 lg:size-4 ${current ? '' : 'text-muted-foreground'}`}
                    aria-hidden
                  />
                  <span className="hidden flex-1 lg:inline">{item.label}</span>
                  {!!item.badge && (
                    <span className="absolute right-1 top-1 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] font-semibold leading-4 text-primary-foreground lg:static lg:px-1.5 lg:text-[11px]">
                      {item.badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}
