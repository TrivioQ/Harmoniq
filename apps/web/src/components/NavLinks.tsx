// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

'use client';

import { Link, usePathname } from '@/i18n/routing';

export interface NavItem {
  href: string;
  label: string;
  /** Match only this exact path (an overview page that prefixes every other one). */
  exact?: boolean;
}

/** Page tabs with the current page marked. Scrolls sideways on narrow screens. */
export function NavLinks({ items, subtle = [] }: { items: NavItem[]; subtle?: NavItem[] }) {
  const pathname = usePathname();
  const tab = (item: NavItem, quiet: boolean) => {
    const current = item.exact
      ? pathname === item.href
      : pathname === item.href || pathname.startsWith(`${item.href}/`);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={current ? 'page' : undefined}
        className={`relative shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
          current
            ? 'text-primary after:absolute after:inset-x-3 after:-bottom-[5px] after:h-0.5 after:rounded-full after:bg-primary'
            : `${quiet ? 'text-muted-foreground/80' : 'text-muted-foreground'} hover:bg-muted hover:text-foreground`
        }`}
      >
        {item.label}
      </Link>
    );
  };
  return (
    <nav className="-mb-px flex items-center gap-0.5 overflow-x-auto pb-1.5 pt-0.5 [scrollbar-width:none]">
      {items.map((i) => tab(i, false))}
      {subtle.length > 0 && <span className="flex-1" />}
      {subtle.map((i) => tab(i, true))}
    </nav>
  );
}
