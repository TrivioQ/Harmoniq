// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

// The theme registry. The colours live in src/styles/themes/<id>.css; this list is what the
// switcher shows and what the server needs to set `data-mode` before first paint.
// To add a theme: create its CSS file, import it in styles/themes/index.css, add it here.

export type ThemeMode = 'light' | 'dark';

export interface ThemeDef {
  id: string;
  label: string;
  mode: ThemeMode;
  /** [page, card, accent]: the preview chip in the switcher. */
  swatch: [string, string, string];
}

export const THEMES: readonly ThemeDef[] = [
  {
    id: 'aurora',
    label: 'Aurora',
    mode: 'light',
    swatch: ['oklch(0.972 0.008 270)', 'oklch(0.997 0.003 270)', 'oklch(0.53 0.19 276)'],
  },
  {
    id: 'midnight',
    label: 'Midnight',
    mode: 'dark',
    swatch: ['oklch(0.158 0.022 265)', 'oklch(0.2 0.022 265)', 'oklch(0.68 0.2 272)'],
  },
  {
    id: 'meadow',
    label: 'Meadow',
    mode: 'light',
    swatch: ['oklch(0.972 0.008 150)', 'oklch(0.997 0.003 150)', 'oklch(0.5 0.14 160)'],
  },
  {
    id: 'sunset',
    label: 'Sunset',
    mode: 'light',
    swatch: ['oklch(0.972 0.011 60)', 'oklch(0.997 0.004 60)', 'oklch(0.58 0.19 32)'],
  },
  {
    id: 'nebula',
    label: 'Nebula',
    mode: 'dark',
    swatch: ['oklch(0.158 0.029 305)', 'oklch(0.2 0.029 305)', 'oklch(0.7 0.22 318)'],
  },
];

export const DEFAULT_THEME = 'aurora';
export const THEME_COOKIE = 'harmoniq-theme';

export function resolveTheme(id: string | undefined): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME)!;
}

/** Browser only: switches the page to `theme` now and remembers it (the server reads the cookie). */
export function applyTheme(theme: ThemeDef): void {
  const root = document.documentElement;
  root.dataset.theme = theme.id;
  root.dataset.mode = theme.mode;
  document.cookie = `${THEME_COOKIE}=${theme.id}; path=/; max-age=31536000; samesite=lax`;
}
