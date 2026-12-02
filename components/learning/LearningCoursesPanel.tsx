"use client";

import { useState } from "react";
import { api } from "@/lib/client";
import { Card, EmptyState, Notice } from "@/components/admin/ui";
import { useI18n } from "@/components/LanguageProvider";
import type { LearningData } from "./useLearningData";

type Save = (path: string, body: Record<string, unknown>, message: string) => Promise<any>;

interface Props {
  data: LearningData;
  save: Save;
}

export function LearningCoursesPanel({ data, save }: Props) {
  const { t: tr } = useI18n();
  const [selected, setSelected] = useState<any>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ title: "", slug: "", summary: "", status: "draft", visibility: "public", level: "beginner", price: 0, salePrice: 0, passingGrade: 70, categoryName: "", tags: "" });
  const [error, setError] = useState("");
  const [curriculum, setCurriculum] = useState<any>(null);
  const [sectionTitle, setSectionTitle] = useState("");
  const [lessonTitle, setLessonTitle] = useState("");
  const [quizTitle, setQuizTitle] = useState("");
  const [questionTitle, setQuestionTitle] = useState("");
  const [quizForQuestion, setQuizForQuestion] = useState(0);

  async function openCourse(id: number) {
    try {
      const detail = await api<any>(`/api/learning/courses?id=${id}`);
      setSelected(detail.course);
      setCurriculum(detail.curriculum);
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load course."); }
  }

  async function submitCourse() {
    setError("");
    try {
      const result = await save("/api/learning/courses", {
        action: "save-course",
        ...form,
        id: selected?.id,
        price: Number(form.price),
        salePrice: Number(form.salePrice),
        passingGrade: Number(form.passingGrade),
        tags: String(form.tags).split(",").map((tag) => tag.trim()).filter(Boolean),
      }, selected ? "Course updated." : "Course created.");
      if (result) {
        setShowForm(false);
        setSelected(result);
        void openCourse(result.id);
      }
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to save course."); }
  }

  async function curriculumAction(action: string, body: Record<string, unknown>, message: string) {
    setError("");
    try {
      await save("/api/learning/courses", { action, courseId: selected?.id, ...body }, message);
      if (selected) await openCourse(selected.id);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); }
  }

  return (
    <div className="grid gap-4 md:grid-cols-3">
      <Card title="Courses" className="md:col-span-1">
        <button className="rm-btn primary mb-3" onClick={() => { setSelected(null); setCurriculum(null); setShowForm(true); }}>{tr("New course")}</button>
        {error && <Notice type="error">{error}</Notice>}
        {!data.courses.length ? <EmptyState>{tr("No courses yet.")}</EmptyState> : (
          <div className="flex flex-col gap-2">
            {data.courses.map((course) => (
              <button key={course.id} className={`rm-btn small ${selected?.id === course.id ? "primary" : ""}`} onClick={() => void openCourse(course.id)}>
                {course.title} <span className="text-xs text-rm-muted">({course.status})</span>
              </button>
            ))}
          </div>
        )}
      </Card>
      <Card title={selected ? selected.title : tr("Course details")} className="md:col-span-2">
        {showForm && (
          <div className="grid gap-3">
            <label className="flex flex-col gap-1"><span className="text-sm">{tr("Title")}</span><input className="ry-input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="flex flex-col gap-1"><span className="text-sm">{tr("Slug")}</span><input className="ry-input" value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} /></label>
              <label className="flex flex-col gap-1"><span className="text-sm">{tr("Category")}</span><input className="ry-input" value={form.categoryName} onChange={(e) => setForm({ ...form, categoryName: e.target.value })} /></label>
            </div>
            <label className="flex flex-col gap-1"><span className="text-sm">{tr("Summary")}</span><textarea className="ry-input" rows={3} value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} /></label>
            <div className="grid gap-3 md:grid-cols-4">
              <label className="flex flex-col gap-1"><span className="text-sm">{tr("Status")}</span><select className="ry-input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="draft">{tr("Draft")}</option><option value="pending">{tr("Pending")}</option><option value="published">{tr("Published")}</option></select></label>
              <label className="flex flex-col gap-1"><span className="text-sm">{tr("Visibility")}</span><select className="ry-input" value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value })}><option value="public">{tr("Public")}</option><option value="registered">{tr("Registered")}</option><option value="private">{tr("Private")}</option></select></label>
              <label className="flex flex-col gap-1"><span className="text-sm">{tr("Price")}</span><input className="ry-input" type="number" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></label>
              <label className="flex flex-col gap-1"><span className="text-sm">{tr("Pass grade")}</span><input className="ry-input" type="number" value={form.passingGrade} onChange={(e) => setForm({ ...form, passingGrade: e.target.value })} /></label>
            </div>
            <div className="flex gap-2"><button className="rm-btn primary" onClick={() => void submitCourse()}>{tr("Save course")}</button><button className="rm-btn" onClick={() => setShowForm(false)}>{tr("Cancel")}</button></div>
          </div>
        )}
        {!showForm && !selected && <EmptyState>{tr("Select a course or create a new one.")}</EmptyState>}
        {!showForm && selected && (
          <div className="grid gap-3">
            <p className="text-sm text-rm-muted">{selected.summary || tr("No summary")}</p>
            <div className="text-xs text-rm-muted">{tr("Status")}: {selected.status} · {tr("Visibility")}: {selected.visibility} · {tr("Level")}: {selected.level}</div>
            <div className="flex gap-2 flex-wrap">
              <button className="rm-btn small" onClick={() => { setForm({ ...selected, tags: (selected.tags || []).join(", ") }); setShowForm(true); }}>{tr("Edit")}</button>
              <button className="rm-btn small" onClick={() => void curriculumAction("duplicate-course", { id: selected.id }, "Course duplicated.")}>{tr("Duplicate")}</button>
              <button className="rm-btn small" onClick={() => void curriculumAction("delete-course", { id: selected.id }, "Course deleted.")}>{tr("Delete")}</button>
            </div>
            <h3 className="font-semibold mt-3">{tr("Curriculum")}</h3>
            <div className="flex gap-2 flex-wrap">
              <input className="ry-input max-w-xs" placeholder={tr("Section title")} value={sectionTitle} onChange={(e) => setSectionTitle(e.target.value)} />
              <button className="rm-btn small" onClick={() => { void curriculumAction("save-section", { title: sectionTitle, position: curriculum?.sections?.length || 0 }, "Section saved."); setSectionTitle(""); }}>{tr("Add section")}</button>
            </div>
            <div className="flex gap-2 flex-wrap">
              <input className="ry-input max-w-xs" placeholder={tr("Lesson title")} value={lessonTitle} onChange={(e) => setLessonTitle(e.target.value)} />
              <button className="rm-btn small" onClick={() => { void curriculumAction("save-lesson", { title: lessonTitle, slug: `${lessonTitle.toLowerCase().replace(/\s+/g, "-")}-${Date.now()}` }, "Lesson saved."); setLessonTitle(""); }}>{tr("Add lesson")}</button>
              <input className="ry-input max-w-xs" placeholder={tr("Quiz title")} value={quizTitle} onChange={(e) => setQuizTitle(e.target.value)} />
              <button className="rm-btn small" onClick={() => { void curriculumAction("save-quiz", { title: quizTitle, slug: `${quizTitle.toLowerCase().replace(/\s+/g, "-")}-${Date.now()}`, passGrade: 70 }, "Quiz saved."); setQuizTitle(""); }}>{tr("Add quiz")}</button>
            </div>
            <div className="flex gap-2 flex-wrap">
              <select className="ry-input max-w-xs" value={quizForQuestion} onChange={(e) => setQuizForQuestion(Number(e.target.value))}>
                <option value={0}>{tr("Select quiz")}</option>
                {(curriculum?.sections || []).flatMap((s: any) => s.items || []).filter((i: any) => i.itemType === "quiz").map((q: any) => <option key={q.id} value={q.id}>{q.title}</option>)}
              </select>
              <input className="ry-input max-w-xs" placeholder={tr("Question title")} value={questionTitle} onChange={(e) => setQuestionTitle(e.target.value)} />
              <button className="rm-btn small" disabled={!quizForQuestion || !questionTitle} onClick={() => { void curriculumAction("save-question", { quizId: quizForQuestion, title: questionTitle, type: "short_answer", correctAnswer: "", points: 1 }, "Question saved."); setQuestionTitle(""); }}>{tr("Add question")}</button>
            </div>
            {(curriculum?.sections || []).map((section: any) => (
              <div key={section.id} className="ry-card-content border border-rm-border rounded">
                <div className="flex items-center justify-between"><strong>{section.title}</strong><button className="rm-btn small" onClick={() => void curriculumAction("delete-section", { id: section.id }, "Section deleted.")}>{tr("Delete")}</button></div>
                {(section.items || []).map((item: any) => (
                  <div key={`${item.itemType}-${item.id}`} className="flex items-center justify-between text-sm py-1">
                    <span>{item.title} <span className="text-xs text-rm-muted">({item.itemType})</span></span>
                    <button className="rm-btn small" onClick={() => void curriculumAction(`delete-${item.itemType}`, { id: item.id }, "Item deleted.")}>{tr("Delete")}</button>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
