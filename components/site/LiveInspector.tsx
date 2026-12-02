"use client";

import React, { useState } from "react";
import { useI18n } from "@/components/LanguageProvider";

export interface LiveInspectorData {
  title: string;
  description: string;
  keyphrase: string;
  scores: { seo: number; readability: number; inclusive: number };
  indexable: boolean;
  schema: boolean;
  assessments: Array<{ label: string; severity: string; message: string }>;
}

export default function LiveInspector({ data }: { data: LiveInspectorData }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const color = (severity: string) => severity === "good" ? "#1f8a4c" : severity === "ok" ? "#b7791f" : severity === "bad" ? "#c53030" : "#718096";

  return (<div style={{ position: "fixed", bottom: 16, insetInlineEnd: 16, zIndex: 10000 }} lang={locale}>
    {open && (<section className="rm-admin-card p-4" style={{ width: "min(380px, calc(100vw - 32px))", maxHeight: "70vh", overflowY: "auto", marginBottom: 8, background: "#fff", boxShadow: "0 12px 36px rgba(0,0,0,.18)" }} aria-label={t("Live SEO inspector")}>
      <h2 className="font-semibold text-sm">{t("Live SEO inspector")}</h2>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
        <div><dt className="text-rm-muted">{t("SEO")}</dt><dd className="text-lg font-semibold">{data.scores.seo}</dd></div>
        <div><dt className="text-rm-muted">{t("Readability")}</dt><dd className="text-lg font-semibold">{data.scores.readability}</dd></div>
        <div><dt className="text-rm-muted">{t("Inclusive")}</dt><dd className="text-lg font-semibold">{data.scores.inclusive}</dd></div>
      </dl>
      <p className="mt-3 text-xs"><strong>{t("Indexable")}:</strong> {data.indexable ? t("Yes") : t("No")} · <strong>{t("Structured data")}:</strong> {data.schema ? t("Yes") : t("No")}</p>
      <p className="mt-2 text-xs text-rm-muted">{t("Focus keyphrase")}: {data.keyphrase || "—"}</p>
      <ul className="mt-3 space-y-2">
        {data.assessments.map((item, index) => (<li key={`${item.label}-${index}`} className="text-xs" style={{ borderInlineStart: `3px solid ${color(item.severity)}`, paddingInlineStart: 8 }}>
          <strong>{item.label}</strong>
          <div className="text-rm-muted">{item.message}</div>
        </li>))}
      </ul>
    </section>)}
    <button type="button" className="rm-btn rm-btn-primary" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
      {open ? t("Close inspector") : t("SEO inspector")}
    </button>
  </div>);
}
