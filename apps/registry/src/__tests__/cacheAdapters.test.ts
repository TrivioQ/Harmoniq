// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import type { ICache } from '@harmoniq/core/dist/ports/ICache';
import { InMemoryLRUCache } from '../adapters/InMemoryLRUCache';
import { RedisCache } from '../adapters/RedisCache';

/** M-4: `setIfAbsent` marks a one-time value (a used SAML assertion) exactly once. */
function setIfAbsentContract(name: string, make: () => ICache | null) {
  describe(`${name} setIfAbsent`, () => {
    const cache = make();
    const run = it.skipIf(!cache);

    afterAll(async () => {
      await cache?.close?.();
    });

    run('sets an absent key once, then refuses', async () => {
      const key = `test:once:${randomUUID()}`;
      expect(await cache!.setIfAbsent(key, 'a', 60)).toBe(true);
      expect(await cache!.setIfAbsent(key, 'b', 60)).toBe(false);
      expect(await cache!.get(key)).toBe('a');
      await cache!.del(key);
    });

    run('lets exactly one of concurrent callers win', async () => {
      const key = `test:race:${randomUUID()}`;
      const results = await Promise.all(
        Array.from({ length: 10 }, () => cache!.setIfAbsent(key, '1', 60))
      );
      expect(results.filter(Boolean)).toHaveLength(1);
      await cache!.del(key);
    });

    run('sets the key again once it expired', async () => {
      const key = `test:ttl:${randomUUID()}`;
      expect(await cache!.setIfAbsent(key, '1', 1)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      expect(await cache!.setIfAbsent(key, '2', 60)).toBe(true);
      await cache!.del(key);
    });
  });
}

setIfAbsentContract('InMemoryLRUCache', () => new InMemoryLRUCache());
// Redis when one is configured (CI and `pnpm docker:up` provide it).
setIfAbsentContract('RedisCache', () =>
  process.env.REDIS_URL
    ? new RedisCache(process.env.REDIS_URL, { connectTimeout: 1_000, maxRetriesPerRequest: 1 })
    : null
);
