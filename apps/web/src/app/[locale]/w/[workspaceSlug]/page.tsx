// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { getFormatter, getTranslations } from 'next-intl/server';
import { Plus } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { roleAtLeast, workspaceApi } from '@/lib/workspaceApi';
import { dailySeries } from '@/lib/usage';
import { moduleStatus, toneClass, toneDot } from '@/lib/moduleStatus';
import { TrendLine } from '@/components/TrendLine';
import { AuditLine } from './AuditLine';

const card = 'rounded-2xl border bg-card text-card-foreground shadow-sm';

export default async function WorkspaceOverview(props: {
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await props.params;
  const t = await getTranslations('WorkspaceOverview');
  const st = await getTranslations('ModuleStatus');
  const format = await getFormatter();
  const workspace = await workspaceApi.get(workspaceSlug);
  const admin = roleAtLeast(workspace.role, 'admin');
  const [audit, { modules }, health, approvals, usage] = await Promise.all([
    workspaceApi.audit(workspaceSlug, { limit: '8' }),
    workspaceApi.modules(workspaceSlug),
    workspaceApi.health(workspaceSlug),
    workspaceApi.approvals(workspaceSlug).catch(() => ({ requests: [] })),
    // PLN-05: usage is for workspace admins.
    admin ? workspaceApi.usage(workspaceSlug, 30).catch(() => null) : null,
  ]);
  const base = `/w/${workspaceSlug}`;
  const series = (moduleId: string, env: string) =>
    health.series.find((s) => s.moduleId === moduleId && s.environment === env)?.hourly ?? [];

  const environments = workspace.hostApps.flatMap((h) => h.environments);
  const frozen = environments.filter((e) => e.frozen).length;
  const pending = approvals.requests.filter((a) => a.status === 'pending_approval');
  const mine = pending.filter((a) => a.canDecide);
  const deploys = usage ? dailySeries(usage.workspace.daily, 'deploys', 30) : null;
  const sum = (xs: { value: number }[]) => xs.reduce((n, x) => n + x.value, 0);

  const stats: Array<{ label: string; value: string; note?: string; trend?: number[] }> = [
    { label: t('remoteModules'), value: format.number(modules.length) },
    {
      label: t('environments'),
      value: format.number(environments.length),
      note: frozen ? t('frozenCount', { count: frozen }) : undefined,
    },
    { label: t('waiting'), value: format.number(mine.length) },
    deploys
      ? {
          label: t('deploys'),
          value: format.number(sum(deploys)),
          trend: deploys.map((d) => d.value),
        }
      : { label: t('hostApps'), value: format.number(workspace.hostApps.length) },
  ];

  // Pipeline columns: each environment name, in the order they first appear.
  const columns = [...new Set(modules.flatMap((m) => m.environments.map((e) => e.name)))].slice(
    0,
    4
  );

  return (
    <div className="container max-w-6xl space-y-8 p-4 md:p-8 lg:p-10">
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-3xl font-semibold tracking-tight">{t('title')}</h1>
          <p className="mt-2 text-muted-foreground">
            {t('description', { workspaceName: workspace.name })}
          </p>
        </div>
        {admin && (
          <Link
            href={`${base}/modules#add-module`}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90"
          >
            <Plus className="size-4" aria-hidden />
            {t('addModule')}
          </Link>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className={`${card} flex flex-col gap-2 p-4 md:p-5`}>
            <span className="text-sm text-muted-foreground">{s.label}</span>
            <div className="flex items-end justify-between gap-2">
              <span className="text-2xl font-semibold tracking-tight md:text-3xl">{s.value}</span>
              {s.trend && <TrendLine values={s.trend} className="hidden shrink-0 sm:block" />}
            </div>
            {s.note && <span className="truncate text-xs text-muted-foreground">{s.note}</span>}
          </div>
        ))}
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section className={`${card} overflow-hidden`}>
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-3 pt-4">
            <div>
              <h2 className="font-semibold">{t('pipeline')}</h2>
              <p className="text-xs text-muted-foreground">{t('pipelineHint')}</p>
            </div>
            <Link
              href={`${base}/modules`}
              className="text-sm font-medium text-primary hover:underline"
            >
              {t('allModules')}
            </Link>
          </div>
          {modules.length === 0 ? (
            <p className="border-t px-5 py-8 text-center text-sm text-muted-foreground">
              {t('noModulesYet')}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="border-y bg-muted/40 text-left text-xs text-muted-foreground">
                    <th scope="col" className="px-5 py-2.5 font-medium">
                      {t('module')}
                    </th>
                    {columns.map((c) => (
                      <th key={c} scope="col" className="px-3 py-2.5 font-medium">
                        {c}
                      </th>
                    ))}
                    <th scope="col" className="px-5 py-2.5 font-medium">
                      {t('status')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {modules.slice(0, 8).map((m) => {
                    const status = moduleStatus(m, series);
                    return (
                      <tr key={m.id} className="border-b last:border-b-0">
                        <th scope="row" className="px-5 py-3 text-left font-medium">
                          <Link
                            href={`${base}/modules/${m.id}`}
                            className="flex items-center gap-2.5 hover:text-primary"
                          >
                            <span
                              className={`size-2 shrink-0 rounded-full ${toneDot[status.tone]}`}
                            />
                            {m.name}
                          </Link>
                        </th>
                        {columns.map((c) => {
                          const env = m.environments.find((e) => e.name === c);
                          return (
                            <td key={c} className="px-3 py-3 font-mono text-[13px]">
                              {env?.active?.version ?? (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                          );
                        })}
                        <td className="px-5 py-3">
                          <span
                            className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${toneClass[status.tone]}`}
                          >
                            {st(
                              status.key,
                              'count' in status
                                ? { count: status.count }
                                : 'percent' in status
                                  ? { percent: status.percent }
                                  : {}
                            )}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-1">
          <section className={`${card} space-y-3 p-4`}>
            <div className="flex items-center justify-between px-1">
              <h2 className="font-semibold">{t('review')}</h2>
              <Link
                href={`${base}/approvals`}
                className="text-sm font-medium text-primary hover:underline"
              >
                {t('reviewAll')}
              </Link>
            </div>
            {mine.length === 0 && (
              <p className="px-1 pb-1 text-sm text-muted-foreground">{t('reviewEmpty')}</p>
            )}
            {mine.slice(0, 3).map((a) => (
              <Link
                key={a.id}
                href={`${base}/approvals`}
                className="flex items-center gap-3 rounded-xl bg-muted/60 p-3 transition-colors hover:bg-muted"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground">
                  {(a.requestedBy.email ?? '?').slice(0, 2).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {t('reviewWhat', { module: a.module, environment: a.environment })}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {t('reviewBy', {
                      who: a.requestedBy.email ?? a.requestedBy.type,
                      when: format.relativeTime(new Date(a.createdAt)),
                    })}
                  </span>
                </span>
              </Link>
            ))}
          </section>

          <section className={`${card} p-4`}>
            <div className="flex items-center justify-between px-1 pb-2">
              <h2 className="font-semibold">{t('recentActivity')}</h2>
              <Link
                href={`${base}/audit`}
                className="text-sm font-medium text-primary hover:underline"
              >
                {t('viewAll')}
              </Link>
            </div>
            <ol className="relative space-y-3 pl-4 before:absolute before:bottom-2 before:left-[3px] before:top-2 before:w-px before:bg-border">
              {audit.events.map((event) => (
                <li key={event.id} className="relative text-sm">
                  <span className="absolute -left-4 top-1.5 size-[7px] rounded-full bg-primary/70 ring-2 ring-card" />
                  <AuditLine event={event} />
                  <time className="block text-xs text-muted-foreground" dateTime={event.createdAt}>
                    {format.relativeTime(new Date(event.createdAt))}
                  </time>
                </li>
              ))}
              {audit.events.length === 0 && (
                <li className="text-sm text-muted-foreground">{t('noActivity')}</li>
              )}
            </ol>
          </section>
        </div>
      </div>
    </div>
  );
}
