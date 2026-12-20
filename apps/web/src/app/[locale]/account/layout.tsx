// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { redirect } from 'next/navigation';
import { AppHeader } from '@/components/AppShell';
import { getMe } from '@/lib/registry';

/** SES-02/03: the signed-in user's account. */
export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  const me = await getMe();
  if (!me) redirect('/auth/login');
  return (
    <div className="min-h-screen flex flex-col">
      <AppHeader context={{ kind: 'admin' }} me={me} nav={[]} />
      <main className="flex-1">
        <div className="p-6 md:p-8 space-y-6 max-w-3xl">{children}</div>
      </main>
    </div>
  );
}
