// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

export interface ICache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  /**
   * Sets `key` only when it is absent, atomically (across replicas with a shared cache).
   * True when this call set it: one-time markers such as a used SAML assertion (M-4).
   */
  setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  invalidatePattern(pattern: string): Promise<void>;
  /** Release connections so the process can exit. */
  close?(): Promise<void>;
}
