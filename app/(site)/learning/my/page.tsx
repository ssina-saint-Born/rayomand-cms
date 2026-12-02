"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/client";
import { Notice, Spinner } from "@/components/admin/ui";

export default function LearningDashboardPage() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void api<any>("/api/learning/progress?action=dashboard").then(setData).catch((e) => setError(e.message));
  }, []);
  if (error) return <main className="rm-public-page mx-auto max-w-5xl px-4 py-10"><Notice type="error">{error}</Notice></main>;
  if (!data) return <main className="rm-public-page mx-auto max-w-5xl px-4 py-10"><Spinner label="Loading dashboard…" /></main>;
  return (
    <main className="rm-public-page mx-auto max-w-5xl px-4 py-10">
      <h1 className="text-3xl font-semibold text-rm-dark">My learning</h1>
      <h2 className="text-xl font-semibold mt-8">Enrolled courses</h2>
      {!data.enrollments.length ? <p className="text-rm-muted mt-2">You are not enrolled in any course yet. <Link className="text-rm-blue" href="/learn">Browse courses</Link></p> : (
        <div className="grid gap-4 md:grid-cols-2 mt-4">
          {data.enrollments.map((item: any) => (
            <Link key={item.id} href={`/learn/${item.slug}`} className="rm-admin-card">
              <div className="ry-card-content">
                <h3 className="font-semibold">{item.title}</h3>
                <div className="w-full bg-rm-border rounded-full h-2 mt-3"><div className="bg-rm-blue h-2 rounded-full" style={{ width: `${item.progress || 0}%` }} /></div>
                <p className="text-xs text-rm-muted mt-1">{item.progress || 0}% · {item.status}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
      <h2 className="text-xl font-semibold mt-8">Certificates</h2>
      {!data.certificates.length ? <p className="text-rm-muted mt-2">No certificates yet.</p> : (
        <div className="grid gap-3 md:grid-cols-2 mt-4">
          {data.certificates.map((cert: any) => (
            <Link key={cert.id} className="rm-admin-card" href={`/learning/certificates/${cert.certificate_uid}`}>
              <div className="ry-card-content"><strong>{cert.course_title}</strong><p className="text-xs text-rm-muted">{cert.certificate_uid} · {cert.grade}</p></div>
            </Link>
          ))}
        </div>
      )}
      <h2 className="text-xl font-semibold mt-8">Notifications</h2>
      {!data.notifications.length ? <p className="text-rm-muted mt-2">No notifications.</p> : (
        <ul className="mt-4 grid gap-2">{data.notifications.map((note: any) => (
          <li key={note.id} className="rm-admin-card"><div className="ry-card-content"><strong>{note.title}</strong><p className="text-sm text-rm-muted">{note.content}</p></div></li>
        ))}</ul>
      )}
    </main>
  );
}
