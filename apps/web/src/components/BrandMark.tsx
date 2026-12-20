// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { Link } from '@/i18n/routing';
import { getBranding } from '@/lib/branding';
import { Layers } from 'lucide-react';

/** INST-14: the instance's logo and name, linking home. */
export async function BrandMark({ collapsible = false }: { collapsible?: boolean } = {}) {
  const brand = await getBranding();
  return (
    <Link
      href="/"
      className="flex items-center gap-2.5 font-semibold text-base tracking-tight hover:opacity-80 transition-opacity"
      style={brand.accentColor ? { color: brand.accentColor } : undefined}
    >
      {brand.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- any instance-hosted URL
        <img src={brand.logoUrl} alt="" className="h-6 w-auto" />
      ) : (
        <span className="brand-tile flex size-7 items-center justify-center rounded-lg">
          <Layers className="size-4" />
        </span>
      )}
      <span className={collapsible ? 'hidden lg:inline' : undefined}>{brand.name}</span>
    </Link>
  );
}
