import { getDb } from "@/lib/db";
import type { User } from "@/lib/types";
import { hasRole } from "@/lib/auth";

export interface LearningViewer {
  user: User | null;
  admin: boolean;
  instructor: boolean;
  student: boolean;
}

export function learningViewer(user: User | null): LearningViewer {
  return {
    user,
    admin: hasRole(user, "administrator"),
    instructor: hasRole(user, "author") || hasRole(user, "editor") || hasRole(user, "administrator"),
    student: !!user,
  };
}

export async function canManageLearning(viewer: LearningViewer): Promise<boolean> {
  return viewer.admin || viewer.instructor;
}

export async function canManageCourse(viewer: LearningViewer, course: any): Promise<boolean> {
  if (viewer.admin) return true;
  if (!viewer.instructor || !course) return false;
  if (Number(course.instructor_id) === Number(viewer.user?.id)) return true;
  const row = await getDb().one(
    "SELECT 1 FROM ry_learning_course_instructors WHERE course_id=$1 AND user_id=$2",
    Number(course.id),
    Number(viewer.user?.id),
  );
  return !!row;
}

export async function isEnrolled(userId: number | undefined, courseId: number): Promise<boolean> {
  if (!userId) return false;
  const row = await getDb().one(
    "SELECT 1 FROM ry_learning_enrollments WHERE course_id=$1 AND user_id=$2 AND status IN ('active','completed')",
    courseId,
    userId,
  );
  return !!row;
}

export async function canViewCourse(viewer: LearningViewer, course: any): Promise<boolean> {
  if (!course) return false;
  if (viewer.admin || await canManageCourse(viewer, course)) return true;
  // Publication comes before visibility: an unfinished course is not public
  // however its visibility is set, or a draft world-readable by ID.
  if (String(course.status || "") !== "published") return false;
  const visibility = String(course.visibility || "public");
  if (visibility === "public") return true;
  if (visibility === "registered") return !!viewer.user;
  return await isEnrolled(viewer.user?.id, Number(course.id));
}

export async function canViewLesson(viewer: LearningViewer, lesson: any): Promise<boolean> {
  if (!lesson) return false;
  const course = await getDb().one("SELECT * FROM ry_learning_courses WHERE id=$1", Number(lesson.course_id));
  if (await canManageCourse(viewer, course)) return true;
  if (!(await canViewCourse(viewer, course))) return false;
  if (Number(lesson.is_preview) === 1 || Number(lesson.is_free) === 1) return true;
  return await isEnrolled(viewer.user?.id, Number(lesson.course_id));
}

export function requireUser(viewer: LearningViewer): User {
  if (!viewer.user) throw new Error("Unauthorized");
  return viewer.user;
}
