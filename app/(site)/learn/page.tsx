import Link from "next/link";
import { listCourses } from "@/lib/learning/courses";
import { ensureLearningDefaults } from "@/lib/learning/settings";

export const dynamic = "force-dynamic";

export default async function LearningCatalogPage() {
  await ensureLearningDefaults().catch(() => undefined);
  let courses: any[] = [];
  try {
    courses = (await listCourses({ status: "published", limit: 60 })).items;
  } catch { courses = []; }
  return (
    <main className="rm-public-page mx-auto max-w-6xl px-4 py-10">
      <h1 className="text-3xl font-semibold text-rm-dark">Learning</h1>
      <p className="text-rm-muted mt-2">Browse courses, lessons and assessments.</p>
      {!courses.length ? <p className="mt-6 text-rm-muted">No published courses yet.</p> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 mt-6">
          {courses.map((course) => (
            <Link key={course.id} href={`/learn/${course.slug}`} className="rm-admin-card hover:shadow-lg transition-shadow">
              <div className="ry-card-content">
                <h2 className="text-lg font-semibold text-rm-dark">{course.title}</h2>
                <p className="text-sm text-rm-muted mt-1 line-clamp-3">{course.summary}</p>
                <div className="text-xs text-rm-muted mt-3 flex gap-3 flex-wrap">
                  <span>{course.level}</span>
                  <span>{course.lesson_count} lessons</span>
                  <span>{course.quiz_count} quizzes</span>
                  <span>{course.enrollment_count} learners</span>
                </div>
                <div className="mt-3 font-semibold text-rm-dark">{Number(course.price) ? `${course.price}` : "Free"}</div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
