// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import { AuthScreen } from '@/components/AuthScreen';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('SignUpPage');
  return { title: t('metaTitle') };
}

/** Accounts are created on first sign-in; this is that, worded for someone new. */
export default async function SignUpPage(props: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await props.searchParams;
  return <AuthScreen mode="signup" error={error} />;
}
