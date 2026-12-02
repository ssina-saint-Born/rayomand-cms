"use client";

import { useState } from "react";
import { api } from "@/lib/client";
import { Card, EmptyState, Notice } from "@/components/admin/ui";
import { useI18n } from "@/components/LanguageProvider";
import type { LearningData } from "./useLearningData";

type Save = (path: string, body: Record<string, unknown>, message: string) => Promise<any>;

export function LearningEnrollmentsPanel({ data, save }: { data: LearningData; save: Save }) {
  const { t: tr } = useI18n();
  const [courseId, setCourseId] = useState("");
  const [users, setUsers] = useState<any[]>([]);
  const [userId, setUserId] = useState("");
  const [message, setMessage] = useState("");

  async function loadUsers() {
    try {
      const list = await api<any[]>("/api/users");
      setUsers(Array.isArray(list) ? list : (list as any).items || []);
    } catch { setUsers([]); }
  }

  return (
    <Card title="Enrollments">
      {message && <Notice type={message.toLowerCase().includes("unable") ? "error" : "success"}>{message}</Notice>}
      <div className="flex gap-2 flex-wrap items-end mb-4">
        <label className="flex flex-col gap-1"><span className="text-sm">{tr("Course")}</span>
          <select className="ry-input" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
            <option value="">{tr("Select course")}</option>
            {data.courses.map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}
          </select>
        </label>
        <button className="rm-btn small" onClick={() => void loadUsers()}>{tr("Load users")}</button>
        <label className="flex flex-col gap-1"><span className="text-sm">{tr("Learner")}</span>
          <select className="ry-input" value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">{tr("Select user")}</option>
            {users.map((user) => <option key={user.id} value={user.id}>{user.display_name || user.username}</option>)}
          </select>
        </label>
        <button className="rm-btn primary small" disabled={!courseId || !userId} onClick={async () => {
          try {
            await save("/api/learning/progress", { action: "enroll", courseId: Number(courseId), userId: Number(userId) }, "Learner enrolled.");
            setMessage("Learner enrolled.");
          } catch (e) { setMessage(e instanceof Error ? e.message : "Unable to enroll."); }
        }}>{tr("Enroll learner")}</button>
      </div>
      {!data.enrollments.length ? <EmptyState>{tr("No enrollments yet.")}</EmptyState> : (
        <table className="rm-table"><thead><tr><th>{tr("Learner")}</th><th>{tr("Course")}</th><th>{tr("Status")}</th><th>{tr("Progress")}</th><th>{tr("Source")}</th><th></th></tr></thead>
        <tbody>{data.enrollments.map((row) => (
          <tr key={row.id}>
            <td>{row.display_name || row.username}</td><td>{row.course_title}</td><td>{row.status}</td><td>{row.progress}%</td><td>{row.source}</td>
            <td className="flex gap-2">
              <button className="rm-btn small" onClick={() => void save("/api/learning/progress", { action: "update-enrollment", id: row.id, status: row.status === "active" ? "cancelled" : "active" }, "Enrollment updated.").catch(() => setMessage("Unable to update."))}>{row.status === "active" ? tr("Cancel") : tr("Activate")}</button>
              <button className="rm-btn small" onClick={() => void save("/api/learning/progress", { action: "reset-progress", enrollmentId: row.id }, "Progress reset.").catch(() => setMessage("Unable to reset."))}>{tr("Reset progress")}</button>
              <button className="rm-btn small" onClick={() => void save("/api/learning/progress", { action: "delete-enrollment", id: row.id }, "Enrollment deleted.").catch(() => setMessage("Unable to delete."))}>{tr("Delete")}</button>
            </td>
          </tr>
        ))}</tbody></table>
      )}
    </Card>
  );
}
