// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/routing';
import { ActionForm } from '@/components/ActionForm';
import { HealthSparkline } from '@/components/HealthSparkline';
import { roleAtLeast, workspaceApi } from '@/lib/workspaceApi';
import { createModuleAction } from '../actions';
import { Lock } from 'lucide-react';
import { moduleStatus, toneClass } from '@/lib/moduleStatus';

const input = 'block w-full rounded-lg border px-3 py-2 text-sm';

export default async function ModulesPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const { workspaceSlug } = await props.params;
  const t = await getTranslations('ModulesPage');
  const st = await getTranslations('ModuleStatus');
  const [{ modules }, workspace, health] = await Promise.all([
    workspaceApi.modules(workspaceSlug),
    workspaceApi.get(workspaceSlug),
    workspaceApi.health(workspaceSlug),
  ]);
  const series = (moduleId: string, env: string) =>
    health.series.find((s) => s.moduleId === moduleId && s.environment === env)?.hourly ?? [];

  const columns = [...new Set(modules.flatMap((m) => m.environments.map((e) => e.name)))].slice(
    0,
    4
  );
  const statusLabel = (m: (typeof modules)[number]) => {
    const status = moduleStatus(m, series);
    return {
      tone: status.tone,
      text: st(
        status.key,
        'count' in status
          ? { count: status.count }
          : 'percent' in status
            ? { percent: status.percent }
            : {}
      ),
    };
  };
  const envCell = (env: (typeof modules)[number]['environments'][number], moduleId: string) => (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 font-mono text-[13px]">
        {env.active?.version ?? <span className="text-muted-foreground">—</span>}
        {env.frozen && <Lock className="size-3 text-muted-foreground" aria-label="frozen" />}
        {env.disabled && (
          <span className="rounded bg-red-100 px-1 font-sans text-xs text-red-800">
            {t('disabledBadge')}
          </span>
        )}
      </div>
      <HealthSparkline
        points={series(moduleId, env.slug)}
        since={health.since}
        label={t('healthLabel', { environment: env.name })}
      />
      {env.canary && (
        <div className="text-xs text-amber-700">
          {t('canaryBadge', {
            version: env.canary.version,
            percent: env.canary.trafficPercent ?? 0,
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="container max-w-6xl space-y-6 p-4 md:p-8 lg:p-10">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-2 text-muted-foreground">{t('description')}</p>
      </div>

      {modules.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed bg-card/50 p-10 text-center">
          <p className="text-muted-foreground">{t('noModules')}</p>
        </div>
      ) : (
        <>
          <section className="hidden overflow-hidden rounded-2xl border bg-card shadow-sm md:block">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                    <th scope="col" className="px-5 py-3 font-medium">
                      {t('module')}
                    </th>
                    {columns.map((c) => (
                      <th key={c} scope="col" className="px-3 py-3 font-medium">
                        {c}
                      </th>
                    ))}
                    <th scope="col" className="px-5 py-3 font-medium">
                      {t('status')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {modules.map((m) => {
                    const status = statusLabel(m);
                    return (
                      <tr key={m.id} className="border-b align-top last:border-b-0">
                        <th scope="row" className="px-5 py-4 text-left font-normal">
                          <Link
                            href={`/w/${workspaceSlug}/modules/${m.id}`}
                            className="group flex items-center gap-3"
                          >
                            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-sm font-semibold text-accent-foreground">
                              {m.name.slice(0, 1).toUpperCase()}
                            </span>
                            <span className="min-w-0">
                              <span className="block font-medium group-hover:text-primary">
                                {m.name}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {m.slug} · {t('hostedOn', { hostAppName: m.hostApp.name })}
                              </span>
                            </span>
                          </Link>
                        </th>
                        {columns.map((c) => {
                          const env = m.environments.find((e) => e.name === c);
                          return (
                            <td key={c} className="px-3 py-4">
                              {env ? (
                                envCell(env, m.id)
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                          );
                        })}
                        <td className="px-5 py-4">
                          <span
                            className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${toneClass[status.tone]}`}
                          >
                            {status.text}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid gap-3 md:hidden">
            {modules.map((m) => {
              const status = statusLabel(m);
              return (
                <Link
                  key={m.id}
                  href={`/w/${workspaceSlug}/modules/${m.id}`}
                  className="space-y-3 rounded-2xl border bg-card p-4 shadow-sm"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-sm font-semibold text-accent-foreground">
                      {m.name.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{m.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {m.slug} · {m.hostApp.name}
                      </span>
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${toneClass[status.tone]}`}
                    >
                      {status.text}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {m.environments.map((env) => (
                      <div key={env.slug} className="rounded-lg bg-muted/60 p-2.5">
                        <div className="mb-1 text-xs text-muted-foreground">{env.name}</div>
                        {envCell(env, m.id)}
                      </div>
                    ))}
                  </div>
                </Link>
              );
            })}
          </div>
        </>
      )}

      {roleAtLeast(workspace.role, 'admin') && (
        <section
          id="add-module"
          className="max-w-xl scroll-mt-24 space-y-3 rounded-2xl border bg-card p-6 shadow-sm"
        >
          <h3 className="font-semibold">{t('addModule')}</h3>
          <ActionForm
            action={createModuleAction.bind(null, workspaceSlug)}
            submitLabel={t('create')}
          >
            <select name="hostApp" className={input} aria-label={t('hostApp')}>
              {workspace.hostApps.map((h) => (
                <option key={h.slug} value={h.slug}>
                  {h.name}
                </option>
              ))}
            </select>
            <input
              name="name"
              required
              placeholder={t('namePlaceholder')}
              className={input}
              aria-label={t('name')}
            />
            <input
              name="slug"
              required
              pattern="[a-z0-9]([a-z0-9-]*[a-z0-9])?"
              placeholder="checkout"
              className={input}
              aria-label={t('slug')}
            />
          </ActionForm>
        </section>
      )}
    </div>
  );
}
