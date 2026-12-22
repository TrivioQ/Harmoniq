// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { loadConfig, ConfigError } from '../config';

const strongSecret = 'x'.repeat(48);
const validKey = Buffer.alloc(32, 1).toString('base64');

describe('loadConfig', () => {
  it('falls back to dev secrets outside production', () => {
    const config = loadConfig({ NODE_ENV: 'development' });
    expect(config.jwtSecret).toBeTruthy();
    expect(config.encryptionKey).toHaveLength(32);
    expect(config.port).toBe(4000);
  });

  it.each([
    ['missing', undefined],
    ['a known default', 'changeme'],
    ['too short', 'short-secret'],
  ])('refuses to start in production when JWT_SECRET is %s', (_label, secret) => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: secret,
        HARMONIQ_ENCRYPTION_KEY: validKey,
        TRUST_PROXY: '10.0.0.0/8',
      })
    ).toThrow(ConfigError);
  });

  it('refuses to start in production without an encryption key', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: strongSecret })).toThrow(
      /HARMONIQ_ENCRYPTION_KEY/
    );
  });

  it('rejects an encryption key that is not 32 bytes', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'development', HARMONIQ_ENCRYPTION_KEY: 'dG9vLXNob3J0' })
    ).toThrow(/32 bytes/);
  });

  it('keeps /metrics closed in production unless made public (or protected)', () => {
    const prod = {
      NODE_ENV: 'production',
      JWT_SECRET: strongSecret,
      HARMONIQ_ENCRYPTION_KEY: validKey,
      TRUST_PROXY: '10.0.0.0/8',
    };
    expect(loadConfig(prod).metrics.allowPublic).toBe(false);
    expect(loadConfig({ ...prod, HARMONIQ_METRICS_PUBLIC: '1' }).metrics.allowPublic).toBe(true);
    expect(loadConfig({ NODE_ENV: 'development' }).metrics.allowPublic).toBe(true);
    expect(
      loadConfig({ NODE_ENV: 'development', HARMONIQ_METRICS_PUBLIC: 'false' }).metrics.allowPublic
    ).toBe(false);
  });

  it('validates bundles on deploy in production unless opted out', () => {
    const prod = {
      NODE_ENV: 'production',
      JWT_SECRET: strongSecret,
      HARMONIQ_ENCRYPTION_KEY: validKey,
      TRUST_PROXY: '10.0.0.0/8',
    };
    expect(loadConfig(prod).validateBundles).toBe(true);
    expect(loadConfig({ ...prod, HARMONIQ_VALIDATE_BUNDLES: '0' }).validateBundles).toBe(false);
    expect(loadConfig({ NODE_ENV: 'development' }).validateBundles).toBe(false);
    expect(
      loadConfig({ NODE_ENV: 'development', HARMONIQ_VALIDATE_BUNDLES: '1' }).validateBundles
    ).toBe(true);
  });

  it('reads the outbound allow-list and refuses a malformed one', () => {
    expect(
      loadConfig({ NODE_ENV: 'development', HARMONIQ_OUTBOUND_ALLOW: ' 10.0.0.0/8, cdn.corp ' })
        .outboundAllow
    ).toEqual(['10.0.0.0/8', 'cdn.corp']);
    expect(() =>
      loadConfig({ NODE_ENV: 'development', HARMONIQ_OUTBOUND_ALLOW: '10.0.0.0/40' })
    ).toThrow(ConfigError);
  });

  it('accepts a strong production configuration', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      JWT_SECRET: strongSecret,
      HARMONIQ_ENCRYPTION_KEY: validKey,
      TRUST_PROXY: '10.0.0.0/8',
    });
    expect(config.isProduction).toBe(true);
  });

  it('only selects redis when a URL is provided', () => {
    expect(loadConfig({ CACHE_ADAPTER: 'redis' }).cacheAdapter).toBe('memory');
    expect(
      loadConfig({ CACHE_ADAPTER: 'redis', REDIS_URL: 'redis://localhost:6380' }).cacheAdapter
    ).toBe('redis');
  });
});

describe('trust proxy', () => {
  it('trusts private-network proxies by default and accepts true, false or a list', () => {
    expect(loadConfig({}).trustProxy).toBe('loopback,linklocal,uniquelocal');
    expect(loadConfig({ TRUST_PROXY: 'false' }).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: 'true' }).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: '10.0.0.0/8' }).trustProxy).toBe('10.0.0.0/8');
  });
});

describe('instance storage config', () => {
  it('accepts S3 without static keys (task role) but not half a key pair', () => {
    expect(
      loadConfig({ STORAGE_ADAPTER: 's3', S3_BUCKET: 'b', S3_REGION: 'eu-west-1' }).storage
    ).toMatchObject({
      adapter: 's3',
      bucket: 'b',
    });
    expect(() =>
      loadConfig({
        STORAGE_ADAPTER: 's3',
        S3_BUCKET: 'b',
        S3_REGION: 'eu-west-1',
        S3_ACCESS_KEY_ID: 'x',
      })
    ).toThrow(ConfigError);
  });

  it('defaults to local storage in development and none in production', () => {
    expect(loadConfig({}).storage.adapter).toBe('local');
    expect(
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'x'.repeat(48),
        HARMONIQ_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
        TRUST_PROXY: '10.0.0.0/8',
      }).storage.adapter
    ).toBe('none');
  });

  describe('HARMONIQ_AUTH_METHODS', () => {
    it('allows every method but dev when unset, and dev with HARMONIQ_DEV_LOGIN', () => {
      expect(loadConfig({}).authMethods).toEqual({
        allowed: ['github', 'email', 'oidc', 'sso-oidc', 'sso-saml'],
        fromEnvironment: false,
      });
      const dev = loadConfig({ HARMONIQ_DEV_LOGIN: '1' });
      expect(dev.authMethods.allowed).toContain('dev');
      expect(dev.devLogin).toBe(true);
      expect(loadConfig({ HARMONIQ_AUTH_METHODS: '  ' }).authMethods.fromEnvironment).toBe(false);
    });

    it('is an allowlist, case and spacing tolerant', () => {
      const config = loadConfig({ HARMONIQ_AUTH_METHODS: ' SSO-SAML, github ' });
      expect(config.authMethods).toEqual({
        allowed: ['github', 'sso-saml'],
        fromEnvironment: true,
      });
      expect(config.devLogin).toBe(false);
    });

    it('turns development login on with "dev"', () => {
      expect(loadConfig({ HARMONIQ_AUTH_METHODS: 'email,dev' }).devLogin).toBe(true);
    });

    it.each([
      ['an unknown method', { HARMONIQ_AUTH_METHODS: 'github,ldap' }, /unknown method "ldap"/],
      ['only separators', { HARMONIQ_AUTH_METHODS: ', ,' }, /at least one/],
      [
        'HARMONIQ_DEV_LOGIN without "dev" in the list',
        { HARMONIQ_AUTH_METHODS: 'email', HARMONIQ_DEV_LOGIN: '1' },
        /does not list "dev"/,
      ],
    ])('refuses %s', (_label, env, message) => {
      expect(() => loadConfig(env)).toThrow(message);
    });

    it('refuses dev in production', () => {
      expect(() =>
        loadConfig({
          NODE_ENV: 'production',
          JWT_SECRET: strongSecret,
          HARMONIQ_ENCRYPTION_KEY: validKey,
          TRUST_PROXY: '10.0.0.0/8',
          HARMONIQ_AUTH_METHODS: 'oidc,dev',
        })
      ).toThrow(/Development login/);
    });
  });

  describe('TRUST_PROXY (H-2)', () => {
    const prod = {
      NODE_ENV: 'production',
      JWT_SECRET: strongSecret,
      HARMONIQ_ENCRYPTION_KEY: validKey,
    };

    it('is required in production, so private networks are not trusted by default', () => {
      expect(() => loadConfig(prod)).toThrow(/TRUST_PROXY must be set in production/);
      expect(() => loadConfig({ ...prod, TRUST_PROXY: '  ' })).toThrow(/TRUST_PROXY/);
      expect(() => loadConfig({ ...prod, TRUST_PROXY: 'true' })).toThrow(/trusts X-Forwarded-For/);
    });

    it('accepts addresses, CIDRs or false', () => {
      expect(loadConfig({ ...prod, TRUST_PROXY: '10.42.0.0/16, 192.0.2.10' }).trustProxy).toBe(
        '10.42.0.0/16,192.0.2.10'
      );
      expect(loadConfig({ ...prod, TRUST_PROXY: 'fd00::/8,loopback' }).trustProxy).toBe(
        'fd00::/8,loopback'
      );
      // Fastify ignores hop counts (it can't check the peer), so they're refused, not lost.
      expect(() => loadConfig({ ...prod, TRUST_PROXY: '1' })).toThrow(/hop counts/);
      expect(loadConfig({ ...prod, TRUST_PROXY: 'false' }).trustProxy).toBe(false);
    });

    it.each([['10.0.0.0/33'], ['proxy.internal'], ['0'], ['10.0.0.0/8,nonsense']])(
      'refuses %s',
      (value) => {
        expect(() => loadConfig({ ...prod, TRUST_PROXY: value })).toThrow(ConfigError);
      }
    );

    it('keeps the local default outside production', () => {
      expect(loadConfig({ NODE_ENV: 'development' }).trustProxy).toBe(
        'loopback,linklocal,uniquelocal'
      );
      expect(loadConfig({ NODE_ENV: 'development', TRUST_PROXY: 'true' }).trustProxy).toBe(true);
    });
  });

  it('warns that HARMONIQ_DOMAIN_GRACE_DAYS is ignored (H-1)', () => {
    expect(loadConfig({ NODE_ENV: 'development' }).warnings).toEqual([]);
    expect(
      loadConfig({ NODE_ENV: 'development', HARMONIQ_DOMAIN_GRACE_DAYS: '30' }).warnings
    ).toEqual([expect.stringMatching(/HARMONIQ_DOMAIN_GRACE_DAYS is deprecated/)]);
  });
});
