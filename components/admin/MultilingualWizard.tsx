"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { PageHeader, Notice, Spinner } from "./ui";

interface Lang { id: number; name: string; slug: string; locale: string }

const SUGGESTED: Array<{ name: string; slug: string; locale: string; is_rtl: boolean; flag_code: string }> = [
    { name: "فارسی", slug: "fa", locale: "fa_IR", is_rtl: true, flag_code: "ir" },
    { name: "العربية", slug: "ar", locale: "ar", is_rtl: true, flag_code: "sa" },
    { name: "English", slug: "en", locale: "en_US", is_rtl: false, flag_code: "us" },
    { name: "Deutsch", slug: "de", locale: "de_DE", is_rtl: false, flag_code: "de" },
    { name: "Français", slug: "fr", locale: "fr_FR", is_rtl: false, flag_code: "fr" },
    { name: "Türkçe", slug: "tr", locale: "tr_TR", is_rtl: false, flag_code: "tr" },
];

// Guided multilingual setup: pick languages, choose URL behavior, optionally
// duplicate the front page.
export default function MultilingualWizard() {
    const { t: tr } = useI18n();
    const [step, setStep] = useState(1);
    const [existing, setExisting] = useState<Lang[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [msg, setMsg] = useState("");
    const [picked, setPicked] = useState<string[]>([]);
    const [def, setDef] = useState("en");
    const [forceLang, setForceLang] = useState(1);
    const [hideDefault, setHideDefault] = useState(true);
    const [browserDetect, setBrowserDetect] = useState(false);
    const [mediaSupport, setMediaSupport] = useState(false);
    const [homeTrans, setHomeTrans] = useState(false);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        (async () => {
            try {
                const d = await api<{ languages: Lang[]; default: string }>("/api/content/languages/wizard");
                setExisting(d.languages || []);
                setDef(d.default || "en");
            }
            catch (e: any) {
                setError(e.message);
            }
            setLoading(false);
        })();
    }, []);

    const existingSlugs = new Set(existing.map((l) => l.slug));
    function togglePick(slug: string) {
        setPicked((p) => p.includes(slug) ? p.filter((s) => s !== slug) : [...p, slug]);
    }

    async function finish() {
        setSaving(true);
        setError("");
        try {
            const newLangs = SUGGESTED.filter((s) => picked.includes(s.slug) && !existingSlugs.has(s.slug))
                .map((s) => ({ name: s.name, slug: s.slug, locale: s.locale, is_rtl: s.is_rtl, flag_code: s.flag_code }));
            const r = await api<{ created: string[]; homeTranslations: number }>("/api/content/languages/wizard", {
                method: "POST",
                body: JSON.stringify({
                    languages: newLangs,
                    default_language: def,
                    force_lang: forceLang,
                    hide_default: hideDefault,
                    browser_detect: browserDetect,
                    media_support: mediaSupport,
                    create_home_translations: homeTrans,
                }),
            });
            setMsg(tr("Setup complete. {0} language(s) added, {1} home page translation(s) created.", {
                "0": String(r.created.length), "1": String(r.homeTranslations),
            }));
            setStep(4);
        }
        catch (e: any) {
            setError(e.message);
        }
        finally {
            setSaving(false);
        }
    }

    if (loading) return <div><PageHeader title={tr("Multilingual setup")}/><Spinner/></div>;

    return (<div>
      <PageHeader title={tr("Multilingual setup")}/>
      {error && <Notice type="error">{error}</Notice>}
      {msg && <Notice type="success">{msg}</Notice>}

      <div className="flex items-center gap-2 mb-6 text-xs">
        {[1, 2, 3].map((n) => (<React.Fragment key={n}>
            <span className={`inline-flex items-center justify-center w-6 h-6 rounded-full ${step >= n ? "bg-rm-blue text-white" : "bg-rm-border text-rm-muted"}`}>{n}</span>
            {n < 3 && <span className="flex-1 h-px bg-rm-border"/>}
          </React.Fragment>))}
      </div>

      {step === 1 && (<div className="rm-admin-card p-4 space-y-3 max-w-xl">
          <h3 className="font-semibold text-sm">{tr("Choose languages")}</h3>
          <p className="text-xs text-rm-muted">{tr("Select the languages your site will publish in.")}</p>
          <div className="grid grid-cols-2 gap-2">
            {SUGGESTED.map((s) => {
                const already = existingSlugs.has(s.slug);
                return (<label key={s.slug} className={`flex items-center gap-2 text-sm p-2 rounded border ${already ? "opacity-60" : "cursor-pointer"}`}>
                    <input type="checkbox" disabled={already} checked={already || picked.includes(s.slug)} onChange={() => togglePick(s.slug)}/>
                    {s.name} <span className="text-xs text-rm-muted">({s.slug})</span>
                    {already && <span className="text-[10px] text-rm-muted ms-auto">{tr("exists")}</span>}
                  </label>);
            })}
          </div>
          <div className="flex justify-end"><button className="rm-btn rm-btn-primary" onClick={() => setStep(2)}>{tr("Next")}</button></div>
        </div>)}

      {step === 2 && (<div className="rm-admin-card p-4 space-y-3 max-w-xl">
          <h3 className="font-semibold text-sm">{tr("URL & behavior")}</h3>
          <label className="block text-xs text-rm-muted">{tr("Default language")}
            <select className="rm-input mt-1" value={def} onChange={(e) => setDef(e.target.value)}>
              {[...new Set([...existing.map((l) => l.slug), ...picked])].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="block text-xs text-rm-muted">{tr("URL mode")}
            <select className="rm-input mt-1" value={forceLang} onChange={(e) => setForceLang(Number(e.target.value))}>
              <option value={0}>{tr("Language set from content (no prefix)")}</option>
              <option value={1}>{tr("Language from directory name (/fa/…)")}</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-rm-muted"><input type="checkbox" checked={hideDefault} onChange={(e) => setHideDefault(e.target.checked)}/> {tr("Hide language code for the default language")}</label>
          <label className="flex items-center gap-2 text-xs text-rm-muted"><input type="checkbox" checked={browserDetect} onChange={(e) => setBrowserDetect(e.target.checked)}/> {tr("Detect browser language")}</label>
          <label className="flex items-center gap-2 text-xs text-rm-muted"><input type="checkbox" checked={mediaSupport} onChange={(e) => setMediaSupport(e.target.checked)}/> {tr("Translate media")}</label>
          <div className="flex justify-between"><button className="rm-btn rm-btn-ghost" onClick={() => setStep(1)}>{tr("Back")}</button><button className="rm-btn rm-btn-primary" onClick={() => setStep(3)}>{tr("Next")}</button></div>
        </div>)}

      {step === 3 && (<div className="rm-admin-card p-4 space-y-3 max-w-xl">
          <h3 className="font-semibold text-sm">{tr("Finish")}</h3>
          <label className="flex items-center gap-2 text-xs text-rm-muted"><input type="checkbox" checked={homeTrans} onChange={(e) => setHomeTrans(e.target.checked)}/> {tr("Duplicate the front page into each new language")}</label>
          <div className="flex justify-between"><button className="rm-btn rm-btn-ghost" onClick={() => setStep(2)}>{tr("Back")}</button><button className="rm-btn rm-btn-primary" disabled={saving} onClick={finish}>{saving ? tr("Saving…") : tr("Finish setup")}</button></div>
        </div>)}

      {step === 4 && (<div className="rm-admin-card p-6 max-w-xl space-y-3">
          <h3 className="font-semibold text-sm">{tr("All set")}</h3>
          <p className="text-xs text-rm-muted">{tr("Your multilingual site is configured. You can fine-tune languages, slugs and fallbacks from the Languages screen.")}</p>
          <div className="flex gap-2">
            <a className="rm-btn rm-btn-primary" href="/studio/languages">{tr("Manage languages")}</a>
            <a className="rm-btn rm-btn-secondary" href="/studio/languages/services">{tr("Configure machine translation")}</a>
          </div>
        </div>)}
    </div>);
}
