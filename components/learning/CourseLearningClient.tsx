"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/client";
import { Notice } from "@/components/admin/ui";

type Props = { course: any; curriculum: any; canManage: boolean };

export default function CourseLearningClient({ course, curriculum, canManage }: Props) {
  const [active, setActive] = useState<any>(null);
  const [enrolled, setEnrolled] = useState(false);
  const [progress, setProgress] = useState<any>(null);
  const [message, setMessage] = useState("");
  const [questionTitle, setQuestionTitle] = useState("");
  const [questionContent, setQuestionContent] = useState("");
  const [note, setNote] = useState("");
  const [price, setPrice] = useState<any>(null);

  async function loadDashboard() {
    try {
      const dashboard = await api<any>("/api/learning/progress?action=dashboard");
      const enrollment = (dashboard.enrollments || []).find((item: any) => Number(item.course_id) === Number(course.id));
      setEnrolled(!!enrollment);
      setProgress(enrollment || null);
    } catch { setEnrolled(false); }
  }

  useEffect(() => {
    void loadDashboard();
    void api<any>(`/api/learning/checkout?courseId=${course.id}`).then(setPrice).catch(() => undefined);
  }, []);

  async function call(action: string, body: Record<string, unknown>, success: string) {
    try {
      await api("/api/learning/progress", { method: "POST", body: JSON.stringify({ action, ...body }) });
      setMessage(success);
      await loadDashboard();
    } catch (e) { setMessage(e instanceof Error ? e.message : "Unable to complete request."); }
  }

  const allItems = [
    ...(curriculum.sections || []).flatMap((section: any) => section.items || []),
    ...(curriculum.unsectioned || []),
  ];
  const preview = allItems.find((item: any) => item.itemType === "lesson" && (Number(item.is_preview) === 1 || Number(item.is_free) === 1));

  return (
    <main className="rm-public-page mx-auto max-w-6xl px-4 py-10">
      <Link href="/learn" className="text-sm text-rm-blue">← Learning</Link>
      <h1 className="text-3xl font-semibold text-rm-dark mt-4">{course.title}</h1>
      <p className="text-rm-muted mt-2">{course.summary}</p>
      <div className="flex gap-2 flex-wrap items-center mt-4">
        {enrolled ? <span className="text-sm text-rm-green">Enrolled · {progress?.progress || 0}%</span> : (
          <button className="rm-btn primary" onClick={() => void (async () => {
            if (Number(price?.amount || 0) > 0) {
              try {
                const result = await api<any>("/api/learning/checkout", { method: "POST", body: JSON.stringify({ action: "start", courseId: course.id }) });
                if (result.redirectUrl) window.location.href = result.redirectUrl;
                else { setMessage("Payment could not be started."); }
              } catch (e) { setMessage(e instanceof Error ? e.message : "Unable to start checkout."); }
            } else {
              await call("enroll", { courseId: course.id }, "You are enrolled.");
            }
          })()}>{Number(price?.amount || 0) > 0 ? `Buy · ${price.amount} ${price.currency}` : "Enroll"}</button>
        )}
        {progress && <button className="rm-btn small" onClick={() => void call("reset-progress", { enrollmentId: progress.id }, "Progress reset.")}>Reset progress</button>}
      </div>
      {message && <div className="mt-4"><Notice type={message.toLowerCase().includes("unable") ? "error" : "success"}>{message}</Notice></div>}

      <div className="grid gap-6 md:grid-cols-3 mt-8">
        <div className="md:col-span-2">
          <h2 className="text-xl font-semibold text-rm-dark">Lessons</h2>
          {(curriculum.sections || []).map((section: any) => (
            <div key={section.id} className="mt-4">
              <h3 className="font-semibold">{section.title}</h3>
              {(section.items || []).map((item: any) => {
                const isPreview = item.itemType === "lesson" && (Number(item.is_preview) === 1 || Number(item.is_free) === 1);
                const unlocked = canManage || ((enrolled && item.dripUnlocked !== false) || isPreview);
                return (
                  <button key={`${item.itemType}-${item.id}`} disabled={!unlocked} className="flex w-full items-center justify-between border-b border-rm-border py-2 text-sm text-left disabled:opacity-50"
                    onClick={() => setActive({ ...item, sectionTitle: section.title })}>
                    <span>{item.title} <span className="text-xs text-rm-muted">({item.itemType})</span></span>
                    <span className="text-xs text-rm-muted">{unlocked ? "Open" : (item.availableAt ? `Available ${new Date(item.availableAt).toLocaleDateString()}` : "Locked")}</span>
                  </button>
                );
              })}
            </div>
          ))}
          {(curriculum.unsectioned || []).map((item: any) => {
            const unlocked = canManage || ((enrolled && item.dripUnlocked !== false) || (item.itemType === "lesson" && (Number(item.is_preview) === 1 || Number(item.is_free) === 1)));
            return (
              <button key={`${item.itemType}-${item.id}`} disabled={!unlocked} className="flex w-full items-center justify-between border-b border-rm-border py-2 text-sm text-left disabled:opacity-50"
                onClick={() => setActive(item)}>
                <span>{item.title} <span className="text-xs text-rm-muted">({item.itemType})</span></span>
                <span className="text-xs text-rm-muted">{unlocked ? "Open" : (item.availableAt ? `Available ${new Date(item.availableAt).toLocaleDateString()}` : "Locked")}</span>
              </button>
            );
          })}
          {!preview && !enrolled && !canManage && <p className="text-sm text-rm-muted mt-4">Enroll to access this course.</p>}
        </div>
        <aside className="grid gap-4 content-start">
          <div className="rm-admin-card"><div className="ry-card-content">
            <h3 className="font-semibold">Course details</h3>
            <p className="text-sm text-rm-muted mt-2">Level: {course.level}</p>
            <p className="text-sm text-rm-muted">Lessons: {allItems.filter((item: any) => item.itemType === "lesson").length}</p>
            <p className="text-sm text-rm-muted">Quizzes: {allItems.filter((item: any) => item.itemType === "quiz").length}</p>
            <p className="text-sm text-rm-muted">Price: {Number(course.price) ? course.price : "Free"}</p>
            <p className="text-sm text-rm-muted">Rating: {course.rating || 0} ({course.reviewCount || 0})</p>
          </div></div>
          <div className="rm-admin-card"><div className="ry-card-content">
            <h3 className="font-semibold">Ask a question</h3>
            <input className="ry-input mt-2" placeholder="Title" value={questionTitle} onChange={(e) => setQuestionTitle(e.target.value)} />
            <textarea className="ry-input mt-2" rows={3} placeholder="Your question" value={questionContent} onChange={(e) => setQuestionContent(e.target.value)} />
            <button className="rm-btn small mt-2" disabled={!enrolled || !questionTitle} onClick={async () => {
              try {
                await api("/api/learning/addons", { method: "POST", body: JSON.stringify({ action: "ask-question", courseId: course.id, title: questionTitle, content: questionContent }) });
                setQuestionTitle(""); setQuestionContent(""); setMessage("Question submitted.");
              } catch (e) { setMessage(e instanceof Error ? e.message : "Unable to ask."); }
            }}>Submit question</button>
          </div></div>
        </aside>
      </div>

      {active && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-start justify-center p-4 overflow-y-auto" role="dialog" aria-label={active.title}>
          <div className="bg-white rounded-lg shadow-xl w-full max-w-3xl p-5">
            <div className="flex items-center justify-between"><h2 className="text-xl font-semibold text-rm-dark">{active.title}</h2><button className="rm-btn small" onClick={() => setActive(null)}>Close</button></div>
            {active.itemType === "lesson" && (
              <div className="mt-4 grid gap-4">
                {active.video_url && <video controls className="w-full" src={active.video_url} />}
                <div className="prose max-w-none" dangerouslySetInnerHTML={{ __html: active.content || "" }} />
                <textarea className="ry-input" rows={4} placeholder="Personal notes" value={note} onChange={(e) => setNote(e.target.value)} />
                <div className="flex gap-2">
                  <button className="rm-btn small" disabled={!note.trim()} onClick={() => void api("/api/learning/progress", { method: "POST", body: JSON.stringify({ action: "save-note", lessonId: active.id, content: note }) }).then(() => setMessage("Note saved.")).catch((e) => setMessage(e.message))}>Save note</button>
                  <button className="rm-btn primary" disabled={!enrolled} onClick={() => void call("complete-lesson", { lessonId: active.id }, "Lesson completed.")}>Mark complete</button>
                </div>
              </div>
            )}
            {active.itemType === "quiz" && <QuizRunner quizId={active.id} enrolled={enrolled || canManage} onMessage={setMessage} onComplete={() => void loadDashboard()} />}
            {active.itemType === "assignment" && <AssignmentSubmit assignmentId={active.id} enrolled={enrolled || canManage} onMessage={setMessage} />}
          </div>
        </div>
      )}
    </main>
  );
}

function QuizRunner({ quizId, enrolled, onMessage, onComplete }: { quizId: number; enrolled: boolean; onMessage: (m: string) => void; onComplete: () => void }) {
  const [attempt, setAttempt] = useState<any>(null);
  const [questions, setQuestions] = useState<any[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState<any>(null);
  useEffect(() => {
    void (async () => {
      try {
        const courseData = await api<any>("/api/learning/courses", { method: "POST", body: JSON.stringify({ action: "questions", quizId }) });
        setQuestions(Array.isArray(courseData) ? courseData : []);
      } catch { setQuestions([]); }
    })();
  }, [quizId]);
  if (!enrolled) return <p className="text-sm text-rm-muted mt-4">Enroll to take this quiz.</p>;
  if (!attempt) return <button className="rm-btn primary mt-4" onClick={() => void api("/api/learning/progress", { method: "POST", body: JSON.stringify({ action: "start-attempt", quizId }) }).then((r: any) => { setAttempt(r); setResult(null); }).catch((e) => onMessage(e.message))}>Start quiz</button>;
  if (result) return <div className="mt-4"><p className="text-lg font-semibold">Score: {result.score}/{result.max_score} ({result.percentage}%)</p>{result.status === "needs_review" && <p className="text-sm text-rm-muted">Awaiting manual review.</p>}</div>;
  return (
    <div className="mt-4 grid gap-4">
      {questions.map((question) => (
        <div key={question.id} className="border-b border-rm-border pb-3">
          <p className="font-medium">{question.title} <span className="text-xs text-rm-muted">({question.points} pts)</span></p>
          {question.type === "single" && (Array.isArray(question.options) ? question.options : []).map((option: any, idx: number) => (
            <label key={idx} className="flex items-center gap-2 text-sm"><input type="radio" name={`q-${question.id}`} checked={answers[String(question.id)] === String(option)} onChange={() => setAnswers({ ...answers, [String(question.id)]: String(option) })} />{String(option)}</label>
          ))}
          {(question.type === "short_answer" || question.type === "essay") && <textarea className="ry-input mt-2" rows={question.type === "essay" ? 5 : 2} value={answers[String(question.id)] || ""} onChange={(e) => setAnswers({ ...answers, [String(question.id)]: e.target.value })} />}
        </div>
      ))}
      <button className="rm-btn primary" onClick={() => void api("/api/learning/progress", { method: "POST", body: JSON.stringify({ action: "submit-attempt", attemptId: attempt.id, answers }) }).then((r: any) => { setResult(r); onMessage("Quiz submitted."); onComplete(); }).catch((e) => onMessage(e.message))}>Submit answers</button>
    </div>
  );
}

function AssignmentSubmit({ assignmentId, enrolled, onMessage }: { assignmentId: number; enrolled: boolean; onMessage: (m: string) => void }) {
  const [content, setContent] = useState("");
  if (!enrolled) return <p className="text-sm text-rm-muted mt-4">Enroll to submit this assignment.</p>;
  return (
    <div className="mt-4 grid gap-3">
      <h3 className="font-semibold">Submit your assignment</h3>
      <textarea className="ry-input" rows={8} value={content} onChange={(e) => setContent(e.target.value)} placeholder="Your submission" />
      <button className="rm-btn primary" onClick={() => void api("/api/learning/progress", { method: "POST", body: JSON.stringify({ action: "submit-assignment", assignmentId, content, attachments: [] }) }).then(() => { setContent(""); onMessage("Assignment submitted."); }).catch((e) => onMessage(e.message))}>Submit</button>
    </div>
  );
}
