import React, { createContext, useContext, useState } from 'react';
import { ko, type I18nDict } from './ko';
import { en } from './en';

export type Locale = 'ko' | 'en';

interface I18nContextValue {
  locale: Locale;
  setLocale: (loc: Locale) => void;
  toggleLocale: () => void;
  t: I18nDict;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'ko',
  setLocale: () => {},
  toggleLocale: () => {},
  t: ko,
});

const STORAGE_KEY = 'relive_locale';

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === 'en' ? 'en' : 'ko';
  });

  const setLocale = (loc: Locale) => {
    setLocaleState(loc);
    localStorage.setItem(STORAGE_KEY, loc);
    document.documentElement.lang = loc;
  };

  const toggleLocale = () => setLocale(locale === 'ko' ? 'en' : 'ko');
  const t = locale === 'ko' ? ko : en;

  return (
    <I18nContext.Provider value={{ locale, setLocale, toggleLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
};

export const useI18n = () => useContext(I18nContext);
