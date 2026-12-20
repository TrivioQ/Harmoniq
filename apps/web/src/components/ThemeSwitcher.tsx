// Copyright The Harmoniq Authors
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Moon, Palette, Sun } from 'lucide-react';
import { THEMES, applyTheme, type ThemeDef } from '@/lib/themes';

// Switches the colour theme. The choice is a cookie, so the server renders the right theme
// on the next request (no flash); the attributes are also set right away for instant feedback.

export function ThemeSwitcher({
  initial,
  label = 'Theme',
  align = 'right',
  placement = 'bottom',
}: {
  initial: string;
  label?: string;
  align?: 'left' | 'right';
  /** Open below the button (headers) or above it (a sidebar footer). */
  placement?: 'bottom' | 'top';
}) {
  const [current, setCurrent] = useState(initial);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (
        e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  function pick(theme: ThemeDef) {
    applyTheme(theme);
    setCurrent(theme.id);
    setOpen(false);
  }

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 w-9 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-sm transition hover:text-foreground hover:border-primary/50"
      >
        <Palette className="size-4" />
      </button>
      {open && (
        <div
          role="menu"
          className={`menu-pop absolute z-50 w-56 rounded-xl border bg-popover p-1.5 text-popover-foreground ${align === 'right' ? 'right-0' : 'left-0'} ${placement === 'top' ? 'bottom-full mb-2' : 'mt-2'}`}
        >
          <p className="px-2 pb-1 pt-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {label}
          </p>
          {THEMES.map((theme) => (
            <button
              key={theme.id}
              type="button"
              role="menuitemradio"
              aria-checked={current === theme.id}
              onClick={() => pick(theme)}
              className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-muted"
            >
              <span
                className="relative flex h-7 w-10 shrink-0 overflow-hidden rounded-md border"
                style={{ background: theme.swatch[0] }}
                aria-hidden
              >
                <span
                  className="absolute bottom-1 left-1 right-3 top-1 rounded-sm"
                  style={{ background: theme.swatch[1] }}
                />
                <span
                  className="absolute bottom-1 right-1 h-3 w-3 rounded-full"
                  style={{ background: theme.swatch[2] }}
                />
              </span>
              <span className="flex-1 text-left font-medium">{theme.label}</span>
              {theme.mode === 'dark' ? (
                <Moon className="size-3.5 text-muted-foreground" />
              ) : (
                <Sun className="size-3.5 text-muted-foreground" />
              )}
              {current === theme.id && <Check className="size-4 text-primary" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
