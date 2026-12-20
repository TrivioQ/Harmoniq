// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { utcSessionUrl } from '../index';

describe('utcSessionUrl (B4)', () => {
  it('adds a UTC session time zone', () => {
    const url = new URL(utcSessionUrl('postgresql://u:p@db:5432/harmoniq'));
    expect(url.searchParams.get('options')).toBe('-c TimeZone=UTC');
  });

  it('keeps other parameters and existing options', () => {
    const url = new URL(
      utcSessionUrl(
        'postgresql://u:p@db:5432/harmoniq?sslmode=require&options=-c%20statement_timeout%3D5000'
      )
    );
    expect(url.searchParams.get('sslmode')).toBe('require');
    expect(url.searchParams.get('options')).toBe('-c statement_timeout=5000 -c TimeZone=UTC');
  });

  it('leaves a URL that sets its own time zone alone', () => {
    const own = 'postgresql://u:p@db/h?options=-c%20TimeZone%3DEurope%2FBerlin';
    expect(utcSessionUrl(own)).toBe(own);
  });

  describe('against Postgres', () => {
    // The server or role may default to another zone; the session must still be UTC.
    const zoned = new URL(process.env.SYSTEM_DATABASE_URL!);
    zoned.searchParams.set('options', '-c statement_timeout=0');
    const client = new PrismaClient({
      datasources: { db: { url: utcSessionUrl(zoned.toString()) } },
    });
    afterAll(() => client.$disconnect());

    it('runs sessions in UTC, so now() defaults match the UTC dates Prisma compares', async () => {
      const [{ tz }] = await client.$queryRaw<
        { tz: string }[]
      >`SELECT current_setting('TimeZone') AS tz`;
      expect(tz).toBe('UTC');
      const [{ drift }] = await client.$queryRaw<{ drift: number }[]>`
        SELECT abs(extract(epoch FROM (now()::timestamp - ${new Date()}::timestamp)))::float AS drift`;
      expect(drift).toBeLessThan(60);
    });
  });
});
