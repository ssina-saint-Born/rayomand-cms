"use client";

import { useState } from "react";
import { Card, EmptyState } from "@/components/admin/ui";
import { useI18n } from "@/components/LanguageProvider";
import type { LearningData } from "./useLearningData";

type Save = (path: string, body: Record<string, unknown>, message: string) => Promise<any>;

export function LearningCommunicationPanel({ data, save }: { data: LearningData; save: Save }) {
  const { t: tr } = useI18n();
  const [selected, setSelected] = useState<any>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="Email templates">
        {!data.templates.length ? <EmptyState>{tr("No templates yet.")}</EmptyState> : (
          <div className="flex flex-col gap-2">
            {data.templates.map((template) => (
              <button key={template.id} className={`rm-btn small ${selected?.id === template.id ? "primary" : ""}`} onClick={() => setSelected(template)}>
                {template.trigger_name} <span className="text-xs text-rm-muted">({template.enabled ? tr("enabled") : tr("disabled")})</span>
              </button>
            ))}
          </div>
        )}
      </Card>
      <Card title={selected ? `${tr("Edit")}: ${selected.trigger_name}` : tr("Template details")}>
        {!selected ? <EmptyState>{tr("Select a template.")}</EmptyState> : (
          <div className="grid gap-3">
            <label className="flex flex-col gap-1"><span className="text-sm">{tr("Subject")}</span><input className="ry-input" value={subject || selected.subject} onChange={(e) => setSubject(e.target.value)} /></label>
            <label className="flex flex-col gap-1"><span className="text-sm">{tr("Body")}</span><textarea className="ry-input" rows={8} value={body || selected.body} onChange={(e) => setBody(e.target.value)} /></label>
            <button className="rm-btn primary" onClick={() => void save("/api/learning/addons", { action: "save-email-template", triggerName: selected.trigger_name, subject: subject || selected.subject, body: body || selected.body }, "Template saved.")}>{tr("Save template")}</button>
          </div>
        )}
      </Card>
    </div>
  );
}
