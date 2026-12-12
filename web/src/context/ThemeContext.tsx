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
  lang: 'en' | 'ar';
  setLang: (lang: 'en' | 'ar') => void;
  toggleLang: () => void;
  isRtl: boolean;
}

const BRAND_KEY = 'klue_portal_brand';
const MODE_KEY = 'klue_portal_mode';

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

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { i18n } = useTranslation();
  const [brand, setBrandState] = useState<BrandTheme>(getInitialBrand);
  const [mode, setModeState] = useState<ColorMode>(getInitialMode);
  const [lang, setLangState] = useState<'en' | 'ar'>(
    i18n.language === 'ar' ? 'ar' : 'en',
  );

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
    if (i18n.language !== lang) {
      void i18n.changeLanguage(lang);
    }
    applyDocumentLanguage(lang);
  }, [lang, i18n]);

  const setBrand = (next: BrandTheme) => setBrandState(next);
  const toggleBrand = () => setBrandState((prev) => (prev === 'odoo' ? 'paradigm' : 'odoo'));
  const setMode = (next: ColorMode) => setModeState(next);
  const toggleMode = () => setModeState((prev) => (prev === 'light' ? 'dark' : 'light'));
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
