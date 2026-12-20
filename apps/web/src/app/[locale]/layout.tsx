// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

import type { Metadata } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import '../globals.css';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { cookies } from 'next/headers';
import { THEME_COOKIE, resolveTheme } from '@/lib/themes';
import { routing } from '../../i18n/routing';
import { getBranding } from '@/lib/branding';
import { InstanceBanner } from '@/components/InstanceBanner';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

// INST-14: the instance's name in the browser tab.
export async function generateMetadata(): Promise<Metadata> {
  const { name } = await getBranding();
  return { title: { default: name, template: `%s · ${name}` } };
}

export default async function RootLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  // Ensure that the incoming `locale` is valid
  if (!(routing.locales as readonly string[]).includes(locale)) {
    notFound();
  }

  const messages = await getMessages();
  const { accentColor } = await getBranding();
  // The visitor's colour theme (a cookie set by the theme switcher).
  const theme = resolveTheme((await cookies()).get(THEME_COOKIE)?.value);

  return (
    <html
      lang={locale}
      data-theme={theme.id}
      data-mode={theme.mode}
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body
        className="min-h-full flex flex-col"
        style={accentColor ? ({ '--brand-accent': accentColor } as React.CSSProperties) : undefined}
      >
        <NextIntlClientProvider messages={messages}>
          <InstanceBanner />
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
