// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { publishBatch, publishWorkOptions } from '../../jobs/publish';
import { ManifestPublisher } from '../../services/manifestPublisher';

describe('manifest.publish worker (B2)', () => {
  it('takes batches with several workers instead of one job per 2-second poll', () => {
    expect(publishWorkOptions(4)).toMatchObject({
      batchSize: 10,
      pollingIntervalSeconds: 0.5,
      localConcurrency: 4,
      burstWhenBatchFull: true,
      perJobResults: true,
    });
  });

  it('publishes a batch in parallel and fails only the job that failed', async () => {
    const started: string[] = [];
    const results = await publishBatch(
      [
        { id: 'j1', data: { environmentId: 'e1' } },
        { id: 'j2', data: { environmentId: 'e2' } },
        { id: 'j3', data: { environmentId: 'e3' } },
      ],
      async (environmentId) => {
        started.push(environmentId);
        await new Promise((r) => setTimeout(r, 20));
        if (environmentId === 'e2') throw new Error('bucket unavailable');
      }
    );
    expect(started).toEqual(['e1', 'e2', 'e3']); // all started before any finished
    expect(results).toEqual([
      { id: 'j1', status: 'completed' },
      { id: 'j2', status: 'failed', output: { message: 'bucket unavailable' } },
      { id: 'j3', status: 'completed' },
    ]);
  });

  it('runs publishes of one environment one after another', async () => {
    const publisher = new ManifestPublisher({} as never);
    const log: string[] = [];
    const calls: Record<string, number> = {};
    publisher.publish = async (environmentId: string) => {
      const call = (calls[environmentId] = (calls[environmentId] ?? 0) + 1);
      log.push(`start ${environmentId}`);
      // The first run is the slowest: without serialization it would finish last.
      await new Promise((r) => setTimeout(r, call === 1 ? 40 : 5));
      log.push(`end ${environmentId}`);
      if (environmentId === 'env-a' && call === 2) throw new Error('fails');
      return null;
    };
    const settled = await Promise.allSettled([
      publisher.publishSerialized('env-a'),
      publisher.publishSerialized('env-a'),
      publisher.publishSerialized('env-a'),
      publisher.publishSerialized('env-b'),
    ]);
    // A failed run doesn't block the next one.
    expect(settled.map((s) => s.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
    // env-a never overlaps itself; env-b doesn't wait for env-a.
    expect(log.filter((l) => l.endsWith('env-a'))).toEqual([
      'start env-a',
      'end env-a',
      'start env-a',
      'end env-a',
      'start env-a',
      'end env-a',
    ]);
    expect(log.indexOf('start env-b')).toBeLessThan(log.indexOf('end env-a'));
  });
});
