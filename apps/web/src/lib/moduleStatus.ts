// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import type { HourlyHealth, ModuleSummary } from './workspaceApi';

export type ModuleStatus =
  | { key: 'disabled'; tone: 'bad' }
  | { key: 'errors'; tone: 'bad'; count: number }
  | { key: 'canary'; tone: 'warn'; percent: number }
  | { key: 'healthy'; tone: 'ok' }
  | { key: 'noTraffic'; tone: 'muted' }
  | { key: 'notDeployed'; tone: 'muted' };

/** One line on a module's state, from its environments and the last 24 hours of loads. */
export function moduleStatus(
  module: ModuleSummary,
  series: (moduleId: string, env: string) => HourlyHealth[]
): ModuleStatus {
  if (module.environments.some((e) => e.disabled)) return { key: 'disabled', tone: 'bad' };
  const points = module.environments.flatMap((e) => series(module.id, e.slug));
  const errors = points.reduce((n, p) => n + p.errorCount, 0);
  if (errors > 0) return { key: 'errors', tone: 'bad', count: errors };
  const canary = module.environments.find((e) => e.canary);
  if (canary) return { key: 'canary', tone: 'warn', percent: canary.canary?.trafficPercent ?? 0 };
  if (!module.environments.some((e) => e.active)) return { key: 'notDeployed', tone: 'muted' };
  return points.some((p) => p.sampleCount > 0)
    ? { key: 'healthy', tone: 'ok' }
    : { key: 'noTraffic', tone: 'muted' };
}

export const toneClass = {
  bad: 'bg-red-50 text-red-700',
  warn: 'bg-amber-50 text-amber-800',
  ok: 'bg-green-50 text-green-700',
  muted: 'bg-muted text-muted-foreground',
} as const;

export const toneDot = {
  bad: 'bg-red-500',
  warn: 'bg-amber-500',
  ok: 'bg-green-500',
  muted: 'bg-gray-400',
} as const;
