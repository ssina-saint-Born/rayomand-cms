"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/components/LanguageProvider";
import type { Locale } from "@/lib/i18n";
import type { AssemblyPhraseLocale, AssemblyPhraseMap } from "@/lib/assembly/phrases";

type Translate = (text: string, values?: Record<string, string | number>) => string;

interface AssemblyI18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: Translate;
  refreshPhrases: () => Promise<void>;
}

const AssemblyI18nContext = createContext<AssemblyI18nContextValue | null>(null);

function interpolate(base: string, values?: Record<string, string | number>): string {
  return values
    ? base.replace(/\{(\w+)\}/g, (token, key) => values[key] == null ? token : String(values[key]))
    : base;
}

function phraseMap(value: unknown): AssemblyPhraseMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: AssemblyPhraseMap = {};
  for (const [key, phrase] of Object.entries(value)) {
    if (typeof phrase === "string" && key.length <= 160 && phrase.length <= 2000) result[key] = phrase;
  }
  return result;
}

export function AssemblyPhraseProvider({
  initialLocale,
  initialPhrases,
  children,
}: {
  initialLocale?: AssemblyPhraseLocale;
  initialPhrases?: AssemblyPhraseMap;
  children: React.ReactNode;
}) {
  const { locale: activeLocale, setLocale, t: baseTranslate } = useI18n();
  const locale = initialLocale ?? activeLocale;
  const [phrases, setPhrases] = useState<AssemblyPhraseMap>(initialPhrases || {});
  const [loadedLocale, setLoadedLocale] = useState<AssemblyPhraseLocale | "">(initialPhrases ? locale : "");
  const requestId = useRef(0);

  const loadPhrases = useCallback(async (target: AssemblyPhraseLocale, signal?: AbortSignal) => {
    const id = ++requestId.current;
    const response = await fetch(`/api/assembly/phrases?locale=${encodeURIComponent(target)}`, {
      signal,
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Unable to load Assembly phrases.");
    if (signal?.aborted || id !== requestId.current) return;
    setPhrases(phraseMap(data.values));
    setLoadedLocale(target);
  }, []);

  useEffect(() => {
    if (initialPhrases && initialLocale === locale) {
      setPhrases(initialPhrases);
      setLoadedLocale(locale);
      return;
    }
    const controller = new AbortController();
    setPhrases({});
    setLoadedLocale("");
    void loadPhrases(locale, controller.signal).catch(() => {
      if (!controller.signal.aborted) setLoadedLocale(locale);
    });
    return () => controller.abort();
  }, [initialLocale, initialPhrases, loadPhrases, locale]);

  const refreshPhrases = useCallback(async () => {
    await loadPhrases(locale);
  }, [loadPhrases, locale]);

  const t = useCallback<Translate>((text, values) => {
    const current = loadedLocale === locale ? phrases : {};
    const override = Object.prototype.hasOwnProperty.call(current, text) ? current[text] : "";
    return interpolate(override && override.trim() ? override : baseTranslate(text), values);
  }, [baseTranslate, loadedLocale, locale, phrases]);

  const value = useMemo(() => ({ locale, setLocale, t, refreshPhrases }), [locale, refreshPhrases, setLocale, t]);
  return <AssemblyI18nContext.Provider value={value}>{children}</AssemblyI18nContext.Provider>;
}

export function useAssemblyI18n(): AssemblyI18nContextValue {
  const context = useContext(AssemblyI18nContext);
  if (!context) throw new Error("AssemblyPhraseProvider is required.");
  return context;
}

export default AssemblyPhraseProvider;
