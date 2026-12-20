// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { moduleRef } from '../lib/context';

describe('moduleRef (B6)', () => {
  it('qualifies a slug with --host-app', () => {
    expect(moduleRef({ hostApp: 'admin' }, 'header')).toBe('admin/header');
  });

  it('leaves the ref alone without a host app, or when already qualified', () => {
    expect(moduleRef({}, 'header')).toBe('header');
    expect(moduleRef({ hostApp: '' }, 'header')).toBe('header');
    expect(moduleRef({ hostApp: 'admin' }, 'storefront/header')).toBe('storefront/header');
  });
});
