'use client';

import { createContext, useContext, useEffect, useState, useCallback } from 'react';

// `preference` is what the user picked ('light' | 'dark' | 'auto').
// `theme` is what is actually applied ('light' | 'dark'): for 'auto' it
// follows the OS color scheme and updates live when that changes.
const ThemeContext = createContext({
  theme: 'dark',
  preference: 'dark',
  setTheme: () => {},
  toggle: () => {},
});

const STORAGE_KEY = 'truecloud-theme';
const PREFERENCES = ['light', 'dark', 'auto'];
const MEDIA_QUERY = '(prefers-color-scheme: dark)';

function systemTheme() {
  try {
    return window.matchMedia(MEDIA_QUERY).matches ? 'dark' : 'light';
  } catch {
    return 'dark';
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
}

export function ThemeProvider({ children, defaultTheme = 'dark' }) {
  const [preference, setPreference] = useState(defaultTheme);
  const [theme, setThemeState] = useState(defaultTheme === 'auto' ? 'dark' : defaultTheme);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    let initial = defaultTheme;
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (PREFERENCES.includes(stored)) initial = stored;
    } catch {}
    setPreference(initial);
    setMounted(true);
  }, [defaultTheme]);

  // Resolve the preference to an applied theme; in auto mode, keep tracking
  // the OS setting for as long as auto is selected.
  useEffect(() => {
    if (preference !== 'auto') {
      setThemeState(preference);
      applyTheme(preference);
      return;
    }
    const resolve = () => {
      const next = systemTheme();
      setThemeState(next);
      applyTheme(next);
    };
    resolve();
    let mql;
    try {
      mql = window.matchMedia(MEDIA_QUERY);
      mql.addEventListener('change', resolve);
    } catch {}
    return () => {
      try { mql?.removeEventListener('change', resolve); } catch {}
    };
  }, [preference]);

  const setTheme = useCallback((next) => {
    if (!PREFERENCES.includes(next)) return;
    setPreference(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {}
  }, []);

  const toggle = useCallback(() => {
    setTheme(theme === 'dark' ? 'light' : 'dark');
  }, [theme, setTheme]);

  return (
    <ThemeContext.Provider value={{ theme, preference, setTheme, toggle, mounted }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
