// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { FastifyInstance } from 'fastify';
import type { Job, JobResult, WorkOptions } from 'pg-boss';

export const PUBLISH_QUEUE = 'manifest.publish';

/**
 * B2: publishing takes milliseconds, so the queue must not be the bottleneck. pg-boss's
 * defaults (one job per 2-second poll) drained 30 simultaneous changes in over a minute;
 * batches, several workers and continuous fetching while batches come back full keep the
 * backlog at about one poll interval.
 */
export function publishWorkOptions(concurrency: number) {
  return {
    batchSize: 10,
    pollingIntervalSeconds: 0.5,
    localConcurrency: concurrency,
    burstWhenBatchFull: true,
    perJobResults: true,
  } satisfies WorkOptions;
}

/** Publishes every environment of a batch; a failure fails (and retries) only its job. */
export async function publishBatch(
  jobs: Array<Pick<Job<{ environmentId: string }>, 'id' | 'data'>>,
  publish: (environmentId: string) => Promise<unknown>
): Promise<JobResult[]> {
  const outcomes = await Promise.allSettled(jobs.map((job) => publish(job.data.environmentId)));
  return outcomes.map((outcome, i) =>
    outcome.status === 'fulfilled'
      ? { id: jobs[i].id, status: 'completed' as const }
      : {
          id: jobs[i].id,
          status: 'failed' as const,
          output: { message: (outcome.reason as Error)?.message ?? String(outcome.reason) },
        }
  );
}

/** M2.1: writes manifests to storage/CDN after changes (enqueued by the mutation pipeline). */
export async function registerPublishJobs(fastify: FastifyInstance) {
  const { boss, publisher } = fastify.container;
  if (!boss) return;

  await boss.createQueue(PUBLISH_QUEUE);
  await boss.work<{ environmentId: string }>(
    PUBLISH_QUEUE,
    publishWorkOptions(fastify.config.publishConcurrency),
    (jobs) => publishBatch(jobs, (environmentId) => publisher.publishSerialized(environmentId))
  );
}
