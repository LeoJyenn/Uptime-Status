import { defaultLocale, type Locale } from '@/i18n/config';
import { resolveLocaleFromCandidates } from '@/i18n/resolve-locale';
import { RouteLoading } from '@/routes/RouteStates';
import { readLocalPreference, writeLocalPreference } from '@/lib/browser-preferences';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { IntlProvider as UseIntlProvider } from 'use-intl';
import enUS from '../locales/en-US.json';
import { mergeMessages, type MessageTree } from './merge-messages';

const STORAGE_KEY = 'uptime-polaris-locale';
const publicCatalogs = import.meta.glob<{ default: MessageTree }>(['../locales/*.json', '!../locales/en-US.json']);
const adminCatalogs = import.meta.glob<{ default: MessageTree }>('../locales/admin/*.json');
const loadedPublic = new Map<Locale, MessageTree>([[defaultLocale, enUS]]);

interface LocaleContextValue {
  locale: Locale;
  setLocale: (next: Locale) => Promise<void>;
  applyDefaultLocale: (next: string, signal?: AbortSignal) => Promise<void>;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

function detectInitialLocale(): Locale {
  const stored = readLocalPreference(STORAGE_KEY);
  return stored ? resolveLocaleFromCandidates([stored]) : detectBrowserLocale();
}

function detectBrowserLocale(): Locale {
  return resolveLocaleFromCandidates(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

const loadedAdmin = new Map<Locale, MessageTree>();
const pending = new Map<string, Promise<MessageTree>>();

function loadMessages(locale: Locale, admin: boolean): Promise<MessageTree> {
  const cache = admin ? loadedAdmin : loadedPublic;
  const ready = cache.get(locale);
  if (ready) return Promise.resolve(ready);
  const key = `${locale}:${admin}`;
  const current = pending.get(key);
  if (current) return current;
  const task = (admin
    ? Promise.all([
        loadMessages(locale, false),
        adminCatalogs[`../locales/admin/${locale}.json`](),
        adminCatalogs[`../locales/admin/${defaultLocale}.json`](),
      ]).then(([base, messages, fallback]) => ({ ...base, admin: mergeMessages(fallback.default, messages.default) }))
    : publicCatalogs[`../locales/${locale}.json`]().then(module => mergeMessages(enUS, module.default))
  ).then(messages => {
    cache.set(locale, messages);
    return messages;
  }).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

export const warmConsoleMessages = (locale: Locale) => loadMessages(locale, true);

export function getRootErrorCopy(): { title: string; description: string; reload: string } {
  let locale = defaultLocale;
  try { locale = detectInitialLocale(); } catch {}
  const messages = loadedPublic.get(locale) ?? enUS;
  return {
    title: (messages.errorPage as MessageTree).title as string,
    description: (messages.errorPage as MessageTree).recoveryHint as string,
    reload: (messages.errorPage as MessageTree).reload as string,
  };
}

// Timestamps follow the device. Calendar-day aggregates set their own UTC zone.
function deviceTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function IntlProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);
  const [timeZone, setTimeZone] = useState(deviceTimeZone);
  useEffect(() => {
    const refresh = () => setTimeZone(deviceTimeZone());
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const { pathname } = useLocation();
  const admin = pathname === '/login' || pathname === '/setup' || pathname === '/admin' || pathname.startsWith('/admin/');
  const catalog = (admin ? loadedAdmin : loadedPublic).get(locale);
  const [, notifyLoaded] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const requestId = useRef(0);
  const userIntent = useRef(false);
  const currentLocale = useRef(locale);
  const currentAdmin = useRef(admin);
  currentAdmin.current = admin;

  useEffect(() => {
    if (catalog) return;
    let cancelled = false;
    void loadMessages(locale, admin).then(() => {
      if (!cancelled && currentLocale.current === locale && currentAdmin.current === admin) {
        setError(null);
        notifyLoaded(version => version + 1);
      }
    }).catch((error: unknown) => {
      if (!cancelled && currentLocale.current === locale && currentAdmin.current === admin) setError(error);
    });
    return () => { cancelled = true; };
  }, [locale, admin, catalog]);

  const changeLocale = useCallback(async (next: Locale, isDefault: boolean, signal?: AbortSignal) => {
    if (signal?.aborted || (isDefault && (currentAdmin.current || userIntent.current || readLocalPreference(STORAGE_KEY)))) return;
    if (!isDefault) userIntent.current = true;
    const request = ++requestId.current;
    while (request === requestId.current) {
      const admin = currentAdmin.current;
      try {
        await loadMessages(next, admin);
      } catch (error) {
        if (request !== requestId.current || signal?.aborted) return;
        throw error;
      }
      if (request !== requestId.current || signal?.aborted) return;
      if (isDefault && (currentAdmin.current || userIntent.current || readLocalPreference(STORAGE_KEY))) return;
      if (admin !== currentAdmin.current) continue;
      currentLocale.current = next;
      setError(null);
      setLocaleState(next);
      if (!isDefault) {
        writeLocalPreference(STORAGE_KEY, next);
      }
      return;
    }
  }, []);

  const setLocale = useCallback((next: Locale) => changeLocale(next, false), [changeLocale]);
  const applyDefaultLocale = useCallback(
    (next: string, signal?: AbortSignal) => changeLocale(next === 'auto' ? detectBrowserLocale() : resolveLocaleFromCandidates([next]), true, signal),
    [changeLocale],
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const value = useMemo(() => ({ locale, setLocale, applyDefaultLocale }), [locale, setLocale, applyDefaultLocale]);
  if (error) throw error;

  return (
    <LocaleContext.Provider value={value}>
      <UseIntlProvider locale={locale} messages={(catalog ?? enUS) as never} timeZone={timeZone} now={new Date()}>
        {catalog ? children : <RouteLoading />}
      </UseIntlProvider>
    </LocaleContext.Provider>
  );
}

export function useLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (!ctx) throw new Error('useLocale must be used within IntlProvider');
  return ctx;
}
