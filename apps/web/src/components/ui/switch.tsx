// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import type { InputHTMLAttributes } from 'react';

/**
 * An on/off switch over a native checkbox, so it posts `name=on` with plain forms and server
 * actions like any checkbox, and needs no client JavaScript.
 */
export function Switch({
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role'>) {
  return (
    <span className={`relative inline-flex h-6 w-10 shrink-0 ${className}`}>
      <input
        type="checkbox"
        role="switch"
        className="peer absolute inset-0 z-10 m-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
        {...props}
      />
      <span
        aria-hidden
        className="pointer-events-none h-6 w-10 rounded-full bg-input transition-colors peer-checked:bg-primary peer-focus-visible:ring-3 peer-focus-visible:ring-ring/40 peer-disabled:opacity-50"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4"
      />
    </span>
  );
}
