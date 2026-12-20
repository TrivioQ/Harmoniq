// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { AuthScreen } from '@/components/AuthScreen';

export default async function LoginPage(props: {
  searchParams: Promise<{ error?: string; sent?: string; email?: string }>;
}) {
  const { error, sent, email } = await props.searchParams;
  return <AuthScreen mode="signin" error={error} sent={sent} sentTo={email} />;
}
