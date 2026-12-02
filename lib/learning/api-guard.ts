import { currentUser } from "@/lib/auth";
import { fail } from "@/lib/api";
import type { User } from "@/lib/types";
import { learningViewer, canManageCourse, type LearningViewer } from "./access";
import { getCourse } from "./courses";
import { LearningValidationError } from "./types";

export async function learningActor(): Promise<{ viewer: LearningViewer; user: User | null }> {
  const user = await currentUser();
  return { viewer: learningViewer(user), user };
}

export async function requireLearningUser(): Promise<{ viewer: LearningViewer; user: User; res?: Response }> {
  const { viewer, user } = await learningActor();
  if (!user) return { viewer, user: null as unknown as User, res: fail("Unauthorized", 401) };
  return { viewer, user };
}

export async function requireInstructor(): Promise<{ viewer: LearningViewer; user: User; res?: Response }> {
  const { viewer, user } = await learningActor();
  if (!user) return { viewer, user: null as unknown as User, res: fail("Unauthorized", 401) };
  if (!viewer.instructor && !viewer.admin) return { viewer, user, res: fail("Forbidden", 403) };
  return { viewer, user };
}

export async function requireCourseManager(courseId: number): Promise<{ viewer: LearningViewer; user: User; course: any; res?: Response }> {
  const { viewer, user } = await learningActor();
  if (!user) return { viewer, user: null as unknown as User, course: null, res: fail("Unauthorized", 401) };
  const course = await getCourse(courseId);
  if (!course) return { viewer, user, course: null, res: fail("Course not found", 404) };
  if (!(await canManageCourse(viewer, course))) return { viewer, user, course, res: fail("Forbidden", 403) };
  return { viewer, user, course };
}

export function learningFailure(error: unknown): Response {
  if (error instanceof LearningValidationError) return fail(error.message, 400);
  const message = error instanceof Error ? error.message : "";
  if (message === "Unauthorized") return fail("Unauthorized", 401);
  if (message === "Forbidden") return fail("Forbidden", 403);
  if (message) return fail(message, 400);
  return fail("Unable to complete this request.", 500);
}
