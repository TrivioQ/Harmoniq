// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { upstreamHeaders } from '@/lib/clientIp';
import { getRegistryUrl } from '@/lib/env';
import { ACCESS_COOKIE } from '@/lib/session';

/**
 * L-9 (GDPR Art. 15/20): the signed-in user's data as a JSON download, streamed from the
 * registry with their session, which authorizes it.
 */
export async function GET(request: NextRequest) {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const upstream = await fetch(`${getRegistryUrl()}/api/me/export`, {
    headers: { ...upstreamHeaders(request.headers), Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!upstream.ok || !upstream.body) {
    const error = await upstream.json().catch(() => null);
    return NextResponse.json(error ?? { error: 'Export failed' }, { status: upstream.status });
  }
  return new NextResponse(upstream.body, {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition':
        upstream.headers.get('content-disposition') ??
        'attachment; filename="harmoniq-account.json"',
      'Cache-Control': 'no-store',
    },
  });
}
