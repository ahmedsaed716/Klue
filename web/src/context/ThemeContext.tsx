import React, { createContext, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BrandTheme, ColorMode } from '../../shared/types';
import { applyDocumentLanguage } from '../i18n';

interface ThemeContextValue {
  brand: BrandTheme;
  setBrand: (brand: BrandTheme) => void;
  toggleBrand: () => void;
  mode: ColorMode;
  setMode: (mode: ColorMode) => void;
  toggleMode: () => void;
  clock: '24h' | '12h';
  setClock: (clock: '24h' | '12h') => void;
  soundEnabled: boolean;
  setSoundEnabled: (enabled: boolean) => void;
  lang: 'en' | 'ar';
  setLang: (lang: 'en' | 'ar') => void;
  toggleLang: () => void;
  isRtl: boolean;
}

const BRAND_KEY = 'klue_portal_brand';
const MODE_KEY = 'klue_portal_mode';
const CLOCK_KEY = 'klue_portal_clock';
const SOUND_KEY = 'klue_portal_sound';

const ThemeContext = createContext<ThemeContextValue | null>(null);

function getInitialBrand(): BrandTheme {
  try {
    const saved = window.localStorage.getItem(BRAND_KEY);
    if (saved === 'odoo' || saved === 'paradigm') return saved;
  } catch {
    // ignore
  }
  return 'odoo';
}

function getInitialMode(): ColorMode {
  try {
    const saved = window.localStorage.getItem(MODE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
    if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    // ignore
  }
  return 'light';
}

function getInitialClock(): '24h' | '12h' {
  try {
    return window.localStorage.getItem(CLOCK_KEY) === '12h' ? '12h' : '24h';
  } catch {
    return '24h';
  }
}

function getInitialSound(): boolean {
  try {
    return window.localStorage.getItem(SOUND_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { i18n } = useTranslation();
  const [brand, setBrandState] = useState<BrandTheme>(getInitialBrand);
  const [mode, setModeState] = useState<ColorMode>(getInitialMode);
  const [clock, setClockState] = useState<'24h' | '12h'>(getInitialClock);
  const [soundEnabled, setSoundEnabledState] = useState<boolean>(getInitialSound);
  const [lang, setLangState] = useState<'en' | 'ar'>(
    i18n.language === 'ar' ? 'ar' : 'en',
  );

  // Ensure brand colors are never overridden by carrier tinting
  useEffect(() => {
    document.documentElement.removeAttribute('data-carrier-accent');
    try {
      window.localStorage.removeItem('klue_portal_match_carrier');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-brand', brand);
    try {
      window.localStorage.setItem(BRAND_KEY, brand);
    } catch {
      // ignore
    }
  }, [brand]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', mode === 'dark');
    try {
      window.localStorage.setItem(MODE_KEY, mode);
    } catch {
      // ignore
    }
  }, [mode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CLOCK_KEY, clock);
    } catch {
      // ignore
    }
  }, [clock]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SOUND_KEY, String(soundEnabled));
    } catch {
      // ignore
    }
  }, [soundEnabled]);

  useEffect(() => {
    if (i18n.language !== lang) {
      void i18n.changeLanguage(lang);
    }
    applyDocumentLanguage(lang);
  }, [lang, i18n]);

  const setBrand = (next: BrandTheme) => setBrandState(next);
  const toggleBrand = () => setBrandState((prev) => (prev === 'odoo' ? 'paradigm' : 'odoo'));
  const setMode = (next: ColorMode) => setModeState(next);
  const toggleMode = () => setModeState((prev) => (prev === 'light' ? 'dark' : 'light'));
  const setClock = (next: '24h' | '12h') => setClockState(next);
  const setSoundEnabled = (next: boolean) => setSoundEnabledState(next);
  const setLang = (next: 'en' | 'ar') => setLangState(next);
  const toggleLang = () => setLangState((prev) => (prev === 'en' ? 'ar' : 'en'));

  return (
    <ThemeContext.Provider
      value={{
        brand,
        setBrand,
        toggleBrand,
        mode,
        setMode,
        toggleMode,
        clock,
        setClock,
        soundEnabled,
        setSoundEnabled,
        lang,
        setLang,
        toggleLang,
        isRtl: lang === 'ar',
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
