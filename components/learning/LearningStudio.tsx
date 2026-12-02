"use client";

import { useState } from "react";
import { Card, EmptyState, Notice, PageHeader, Spinner } from "@/components/admin/ui";
import { useI18n } from "@/components/LanguageProvider";
import { useSearchParams } from "next/navigation";
import { useLearningData } from "./useLearningData";
import { LearningCoursesPanel } from "./LearningCoursesPanel";
import { LearningEnrollmentsPanel } from "./LearningEnrollmentsPanel";
import { LearningMonetizationPanel } from "./LearningMonetizationPanel";
import { LearningCommunicationPanel } from "./LearningCommunicationPanel";
import { LearningSettingsPanel } from "./LearningSettingsPanel";
import { LearningContentBankPanel } from "./LearningContentBankPanel";

type Tab = "overview" | "courses" | "enrollments" | "assessments" | "monetization" | "content-bank" | "communication" | "settings";
const TABS: Tab[] = ["overview", "courses", "enrollments", "assessments", "monetization", "content-bank", "communication", "settings"];

export default function LearningStudio() {
  const { t: tr } = useI18n();
  const params = useSearchParams();
  const initial = (params.get("tab") || "overview") as Tab;
  const [tab, setTab] = useState<Tab>(TABS.includes(initial) ? initial : "overview");
  const [flash, setFlash] = useState("");
  const { data, loading, error, refresh, mutate } = useLearningData();

  async function save(path: string, body: Record<string, unknown>, message: string) {
    try {
      const result = await mutate(path, body, message);
      setFlash(result.message);
      return result.result;
    } catch (e) {
      setFlash(e instanceof Error ? e.message : "Unable to save.");
      return null;
    }
  }

  return (
    <div className="rm-admin-page">
      <PageHeader title="Learning" action={<button className="rm-btn primary" onClick={() => void refresh()}>{tr("Refresh")}</button>} />
      <nav className="ry-tabs flex gap-2 flex-wrap mb-4" aria-label={tr("Learning sections")}>
        {TABS.map((item) => (
          <button key={item} className={`rm-btn small ${item === tab ? "primary" : ""}`} onClick={() => setTab(item)}>{tr(item.replace("-", " "))}</button>
        ))}
      </nav>
      {flash && <Notice type={flash.toLowerCase().includes("error") || flash.toLowerCase().includes("unable") ? "error" : "success"}>{flash}</Notice>}
      {error && <Notice type="error">{error}</Notice>}
      {loading ? <Spinner label="Loading learning studio…" /> : (
        <div className="grid gap-4">
          {tab === "overview" && (
            <>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <Card title="Courses"><span className="text-2xl font-semibold text-rm-dark">{data.analytics.courses ?? data.courses.length}</span></Card>
                <Card title="Enrollments"><span className="text-2xl font-semibold text-rm-dark">{data.analytics.enrollments ?? data.enrollments.length}</span></Card>
                <Card title="Completion rate"><span className="text-2xl font-semibold text-rm-dark">{data.analytics.completionRate ?? 0}%</span></Card>
                <Card title="Certificates"><span className="text-2xl font-semibold text-rm-dark">{data.analytics.certificates ?? 0}</span></Card>
              </div>
              <Card title="Popular courses">
                {!data.analytics.topCourses?.length ? <EmptyState>{tr("No enrollments yet.")}</EmptyState> : (
                  <table className="rm-table"><thead><tr><th>{tr("Course")}</th><th>{tr("Students")}</th><th>{tr("Average progress")}</th></tr></thead>
                  <tbody>{data.analytics.topCourses.map((row: any) => <tr key={row.id}><td>{row.title}</td><td>{row.students}</td><td>{row.avg_progress}%</td></tr>)}</tbody></table>
                )}
              </Card>
            </>
          )}
          {tab === "courses" && <LearningCoursesPanel data={data} save={save} />}
          {tab === "enrollments" && <LearningEnrollmentsPanel data={data} save={save} />}
          {tab === "assessments" && (
            <Card title="Gradebook">
              {!data.gradebook.length ? <EmptyState>{tr("No grades yet.")}</EmptyState> : (
                <table className="rm-table"><thead><tr><th>{tr("Learner")}</th><th>{tr("Course")}</th><th>{tr("Score")}</th><th>{tr("Grade")}</th></tr></thead>
                <tbody>{data.gradebook.map((row: any) => <tr key={row.id}><td>{row.display_name || row.username}</td><td>{row.course_title}</td><td>{row.total_mark}</td><td>{row.grade}</td></tr>)}</tbody></table>
              )}
            </Card>
          )}
          {tab === "monetization" && <LearningMonetizationPanel data={data} save={save} />}
          {tab === "content-bank" && <LearningContentBankPanel save={save} />}
          {tab === "communication" && <LearningCommunicationPanel data={data} save={save} />}
          {tab === "settings" && <LearningSettingsPanel data={data} save={save} />}
        </div>
      )}
    </div>
  );
}
