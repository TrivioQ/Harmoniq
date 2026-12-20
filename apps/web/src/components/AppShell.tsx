// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { getTranslations } from 'next-intl/server';
import type { MeResponse } from '@harmoniq/core/dist/schemas/AuthSchemas';
import { cookies } from 'next/headers';
import {
  ChevronDown,
  ChevronsUpDown,
  LogOut,
  ShieldCheck,
  LayoutGrid,
  UserRound,
} from 'lucide-react';
import { Link } from '@/i18n/routing';
import { BrandMark } from './BrandMark';
import { NavLinks, type NavItem } from './NavLinks';
import { ThemeSwitcher } from './ThemeSwitcher';
import { SideNav, type SideNavSection } from './SideNav';
import { THEME_COOKIE, resolveTheme } from '@/lib/themes';

// TAD-08: the navigation the org, workspace and admin layouts share: breadcrumbs, an
// organization and workspace switcher, and a user menu. Plain <details> menus: they work
// without client JavaScript.

export type ShellContext =
  | { kind: 'org'; slug: string; name: string }
  | { kind: 'workspace'; slug: string; name: string; org?: { slug: string; name: string } }
  | { kind: 'admin' };

const menu =
  'menu-pop absolute z-50 mt-2 w-72 max-h-[70vh] overflow-y-auto rounded-xl border bg-popover text-popover-foreground p-1.5 text-sm';
const item = 'block rounded-lg px-2.5 py-1.5 transition-colors hover:bg-muted';

/** Brand / organization / workspace, each a link up. */
export function Breadcrumbs({
  context,
  showBrand = true,
}: {
  context: ShellContext;
  /** Off where the brand is already on screen (the sidebar). */
  showBrand?: boolean;
}) {
  const sep = <span className="text-muted-foreground/50 text-sm select-none">/</span>;
  return (
    <div className="flex items-center gap-3 min-w-0">
      {showBrand && <BrandMark />}
      {context.kind === 'org' && (
        <>
          {showBrand && sep}
          <Link
            href={`/orgs/${context.slug}`}
            className="font-medium text-sm truncate hover:text-primary transition-colors"
          >
            {context.name}
          </Link>
        </>
      )}
      {context.kind === 'workspace' && (
        <>
          {context.org && (
            <>
              {showBrand && sep}
              <Link
                href={`/orgs/${context.org.slug}`}
                className="text-sm text-muted-foreground hover:text-primary truncate"
              >
                {context.org.name}
              </Link>
            </>
          )}
          {(showBrand || context.org) && sep}
          <Link
            href={`/w/${context.slug}`}
            className="font-medium text-sm truncate hover:text-primary transition-colors"
          >
            {context.name}
          </Link>
        </>
      )}
    </div>
  );
}

/** Jump to any organization or workspace you belong to. */
export async function ContextSwitcher({
  me,
  context,
  variant = 'pill',
}: {
  me: MeResponse;
  context: ShellContext;
  /** `card`: the current organization or workspace, for the top of a sidebar. */
  variant?: 'pill' | 'card';
}) {
  const t = await getTranslations('Shell');
  const current = context.kind === 'admin' ? null : context.slug;
  const orgName = new Map(me.organizations.map((o) => [o.slug, o.name]));
  const standalone = me.workspaces.filter((w) => !w.organization);
  const byOrg = me.organizations.map((o) => ({
    ...o,
    workspaces: me.workspaces.filter((w) => w.organization === o.slug),
  }));
  // Workspaces of organizations you are not a member of (e.g. through a workspace invite).
  const otherOrgs = [
    ...new Set(
      me.workspaces.map((w) => w.organization).filter((o): o is string => !!o && !orgName.has(o))
    ),
  ];

  return (
    <details className="relative">
      {variant === 'card' && context.kind !== 'admin' ? (
        <summary
          title={context.name}
          className="flex cursor-pointer items-center justify-center gap-2.5 rounded-xl border bg-card p-1.5 shadow-sm transition hover:border-primary/50 lg:justify-start lg:p-2"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-sm font-semibold text-accent-foreground">
            {context.name.slice(0, 2).toUpperCase()}
          </span>
          <span className="hidden min-w-0 flex-1 flex-col leading-tight lg:flex">
            <span className="truncate text-sm font-medium">{context.name}</span>
            <span className="truncate text-xs text-muted-foreground">
              {context.kind === 'workspace'
                ? (context.org?.name ?? t('workspace'))
                : t('organization')}
            </span>
          </span>
          <ChevronsUpDown className="hidden size-4 shrink-0 text-muted-foreground lg:block" />
        </summary>
      ) : (
        <summary className="flex cursor-pointer items-center gap-1.5 rounded-full border bg-card px-3 py-1.5 text-sm shadow-sm transition hover:border-primary/50">
          <LayoutGrid className="size-3.5 text-muted-foreground" />
          {t('switch')}
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </summary>
      )}
      <div className={`${menu} ${variant === 'card' ? 'left-0' : 'right-0'}`}>
        {byOrg.map((o) => (
          <div key={o.slug} className="mb-2">
            <Link
              href={`/orgs/${o.slug}`}
              className={`${item} font-medium ${current === o.slug ? 'bg-accent text-accent-foreground' : ''}`}
            >
              {o.name}
            </Link>
            {o.workspaces.map((w) => (
              <Link
                key={w.slug}
                href={`/w/${w.slug}`}
                className={`${item} pl-6 ${current === w.slug ? 'bg-accent text-accent-foreground' : ''}`}
              >
                {w.name}
              </Link>
            ))}
          </div>
        ))}
        {[...otherOrgs.map((o) => ({ org: o })), { org: null }].map(({ org }) => {
          const list = org ? me.workspaces.filter((w) => w.organization === org) : standalone;
          if (!list.length) return null;
          return (
            <div key={org ?? '-'} className="mb-2">
              <p className="px-2.5 py-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {org ?? t('standalone')}
              </p>
              {list.map((w) => (
                <Link
                  key={w.slug}
                  href={`/w/${w.slug}`}
                  className={`${item} pl-6 ${current === w.slug ? 'bg-accent text-accent-foreground' : ''}`}
                >
                  {w.name}
                </Link>
              ))}
            </div>
          );
        })}
        <Link href="/" className={`${item} border-t mt-1 pt-2 text-muted-foreground`}>
          {t('allWorkspaces')}
        </Link>
      </div>
    </details>
  );
}

/** Who you are signed in as, the admin panel for instance admins, and sign-out. */
export async function UserMenu({ me }: { me: MeResponse }) {
  const t = await getTranslations('Shell');
  const initial = (me.user.name || me.user.email).slice(0, 1).toUpperCase();
  return (
    <details className="relative">
      <summary
        className="brand-tile flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-sm font-semibold transition hover:brightness-110"
        aria-label={t('account')}
      >
        {initial}
      </summary>
      <div className={`${menu} right-0 w-64`}>
        <p className="px-2.5 py-2 text-xs text-muted-foreground truncate border-b mb-1">
          {me.user.email}
        </p>
        <Link href="/" className={`${item} flex items-center gap-2`}>
          <LayoutGrid className="size-4 text-muted-foreground" />
          {t('home')}
        </Link>
        {/* SES-02/03: sessions and multi-factor authentication. */}
        <Link href="/account" className={`${item} flex items-center gap-2`}>
          <UserRound className="size-4 text-muted-foreground" />
          {t('account')}
        </Link>
        {me.user.isInstanceAdmin && (
          <Link href="/admin" className={`${item} flex items-center gap-2`}>
            <ShieldCheck className="size-4 text-muted-foreground" />
            {t('admin')}
          </Link>
        )}
        <form action="/api/auth/logout" method="post" className="border-t mt-1 pt-1">
          <button type="submit" className={`${item} flex w-full items-center gap-2 text-left`}>
            <LogOut className="size-4 text-muted-foreground" />
            {t('signOut')}
          </button>
        </form>
      </div>
    </details>
  );
}

/** The theme picker, rendered with the theme the request's cookie selects. */
export async function ThemeMenu({
  align = 'right',
  placement = 'bottom',
}: {
  align?: 'left' | 'right';
  placement?: 'bottom' | 'top';
}) {
  const t = await getTranslations('Shell');
  const theme = resolveTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <ThemeSwitcher initial={theme.id} label={t('theme')} align={align} placement={placement} />
  );
}

/**
 * The header the organization, workspace and account pages share: brand and context on the
 * first row, the page tabs on the second.
 */
export function AppHeader({
  context,
  me,
  nav,
  subtle,
}: {
  context: ShellContext;
  me: MeResponse;
  nav: NavItem[];
  /** Links shown quieter and pushed to the end (settings). */
  subtle?: NavItem[];
}) {
  return (
    <header className="glass sticky top-0 z-50 w-full border-b">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4 md:px-9">
        <div className="flex min-w-0 flex-1 items-center">
          <Breadcrumbs context={context} />
        </div>
        <ContextSwitcher me={me} context={context} />
        <ThemeMenu />
        <UserMenu me={me} />
      </div>
      {nav.length > 0 && (
        <div className="mx-auto max-w-6xl px-2 md:px-7">
          <NavLinks items={nav} subtle={subtle} />
        </div>
      )}
    </header>
  );
}

/** The signed-in person at the foot of the sidebar: a menu, and sign-out one click away. */
export async function SidebarUser({ me }: { me: MeResponse }) {
  const t = await getTranslations('Shell');
  const initial = (me.user.name || me.user.email).slice(0, 1).toUpperCase();
  return (
    <div className="flex flex-col items-center gap-1.5 lg:flex-row">
      <details className="relative min-w-0 lg:flex-1">
        <summary
          aria-label={t('account')}
          className="flex cursor-pointer items-center gap-2.5 rounded-lg p-1 transition-colors hover:bg-muted"
        >
          <span className="brand-tile flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold">
            {initial}
          </span>
          <span className="hidden min-w-0 flex-col leading-tight lg:flex">
            <span className="truncate text-sm font-medium">{me.user.name || me.user.email}</span>
            {me.user.name && (
              <span className="truncate text-xs text-muted-foreground">{me.user.email}</span>
            )}
          </span>
        </summary>
        <div className={`${menu} bottom-full left-0 mb-2 mt-0 w-60`}>
          <Link href="/" className={`${item} flex items-center gap-2`}>
            <LayoutGrid className="size-4 text-muted-foreground" />
            {t('home')}
          </Link>
          <Link href="/account" className={`${item} flex items-center gap-2`}>
            <UserRound className="size-4 text-muted-foreground" />
            {t('account')}
          </Link>
          {me.user.isInstanceAdmin && (
            <Link href="/admin" className={`${item} flex items-center gap-2`}>
              <ShieldCheck className="size-4 text-muted-foreground" />
              {t('admin')}
            </Link>
          )}
        </div>
      </details>
      <form action="/api/auth/logout" method="post">
        <button
          type="submit"
          aria-label={t('signOut')}
          title={t('signOut')}
          className="flex size-9 items-center justify-center rounded-lg border bg-card text-muted-foreground shadow-sm transition hover:border-red-300 hover:text-red-700"
        >
          <LogOut className="size-4" />
        </button>
      </form>
    </div>
  );
}

/**
 * The organization and workspace shell: a sidebar from `md` (an icon rail until `lg`), and on
 * phones a top bar with the pages as a row of chips.
 */
export async function SidebarShell({
  context,
  me,
  sections,
  banners,
  children,
}: {
  context: Exclude<ShellContext, { kind: 'admin' }>;
  me: MeResponse;
  sections: SideNavSection[];
  /** Status lines shown above the page (quotas, support access, suspension). */
  banners?: React.ReactNode;
  children: React.ReactNode;
}) {
  const t = await getTranslations('Shell');
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-[76px] shrink-0 flex-col gap-4 border-r bg-card/60 px-3 py-4 backdrop-blur md:flex lg:w-64">
        <div className="flex justify-center px-1 lg:justify-start">
          <BrandMark collapsible />
        </div>
        <ContextSwitcher me={me} context={context} variant="card" />
        <SideNav sections={sections} label={t('navigation')} />
        <div className="flex flex-col items-center gap-2 border-t pt-3 lg:items-stretch">
          <div className="flex items-center gap-2 lg:px-1">
            <ThemeMenu placement="top" align="left" />
            <span className="hidden text-xs text-muted-foreground lg:inline">{t('theme')}</span>
          </div>
          <SidebarUser me={me} />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass sticky top-0 z-40 border-b">
          <div className="flex h-14 items-center gap-3 px-4 md:px-8">
            <div className="md:hidden">
              <BrandMark />
            </div>
            <div className="hidden min-w-0 flex-1 md:flex">
              <Breadcrumbs context={context} showBrand={false} />
            </div>
            <div className="flex-1 md:hidden" />
            <div className="flex items-center gap-2 md:hidden">
              <ContextSwitcher me={me} context={context} />
              <ThemeMenu />
              <UserMenu me={me} />
            </div>
          </div>
          <div className="md:hidden">
            <SideNav sections={sections} label={t('navigation')} variant="bar" />
          </div>
        </header>
        {banners}
        <main className="flex-1">{children}</main>
      </div>
    </div>
  );
}
