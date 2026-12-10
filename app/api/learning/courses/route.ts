import { ok, fail, readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { learningActor, learningFailure, requireCourseManager, requireInstructor } from "@/lib/learning/api-guard";
import { canViewCourse, canManageCourse } from "@/lib/learning/access";
import { deleteCourse, duplicateCourse, getCourse, listCourses, saveCourse } from "@/lib/learning/courses";
import { deleteAssignment, deleteLesson, deleteQuiz, deleteQuestion, listCurriculum, listQuestions, saveAssignment, saveLesson, saveQuiz, saveQuestion, saveSection, deleteSection } from "@/lib/learning/curriculum";
import { ensureLearningDefaults } from "@/lib/learning/settings";
import { validateLearningId } from "@/lib/learning/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get("id") || url.searchParams.get("slug") || "";
  const { viewer } = await learningActor();
  await ensureLearningDefaults();
  if (id) {
    const course = await getCourse(/^\d+$/.test(id) ? Number(id) : id);
    if (!course) return fail("Course not found", 404);
    if (!(await canViewCourse(viewer, course))) return fail("Forbidden", 403);
    const curriculum = await listCurriculum(Number(course.id));
    return ok({ course, curriculum, canManage: await canManageCourse(viewer, course) });
  }
  const requested = url.searchParams.get("status");
  // A list is read by anonymous visitors and by uploading front-ends too, so an
  // unspecified status means "published" unless the caller may manage courses.
  const mayManage = viewer.admin || viewer.instructor;
  const result = await listCourses({
    status: requested || (mayManage ? undefined : "published"),
    categoryId: Number(url.searchParams.get("categoryId")) || undefined,
    instructorId: Number(url.searchParams.get("instructorId")) || undefined,
    search: url.searchParams.get("q") || undefined,
    limit: Number(url.searchParams.get("limit")) || undefined,
    offset: Number(url.searchParams.get("offset")) || undefined,
    order: url.searchParams.get("order") || undefined,
  });
  return ok(result);
}

export async function POST(req: Request) {
  const body = await readBody(req);
  const action = String(body.action || "save-course");
  try {
    if (action === "save-course") {
      const gate = await requireInstructor();
      if (gate.res) return gate.res;
      const course = await saveCourse(body, body.id ? Number(body.id) : undefined);
      return ok(course, body.id ? 200 : 201);
    }
    if (action === "duplicate-course") {
      const gate = await requireInstructor();
      if (gate.res) return gate.res;
      return ok(await duplicateCourse(Number(body.id)), 201);
    }
    if (action === "delete-course") {
      const gate = await requireCourseManager(Number(body.id));
      if (gate.res) return gate.res;
      return ok({ deleted: await deleteCourse(Number(body.id)) });
    }
    if (action === "save-section") {
      const gate = await requireCourseManager(Number(body.courseId));
      if (gate.res) return gate.res;
      return ok(await saveSection(Number(body.courseId), body, body.id ? Number(body.id) : undefined));
    }
    if (action === "delete-section") {
      const section = await getSectionCourse(Number(body.id));
      const gate = await requireCourseManager(section);
      if (gate.res) return gate.res;
      return ok({ deleted: await deleteSection(Number(body.id)) });
    }
    const itemActions: Record<string, (id: number) => Promise<boolean>> = {
      "save-lesson": async () => true,
      "delete-lesson": deleteLesson,
      "save-quiz": async () => true,
      "delete-quiz": deleteQuiz,
      "save-assignment": async () => true,
      "delete-assignment": deleteAssignment,
      "save-question": async () => true,
      "delete-question": deleteQuestion,
    };
    if (itemActions[action]) {
      let courseId = Number(body.courseId);
      if (!courseId && body.id) courseId = await findItemCourse(action, Number(body.id));
      const gate = await requireCourseManager(courseId);
      if (gate.res) return gate.res;
      if (action === "save-lesson") return ok(await saveLesson(courseId, body, body.id ? Number(body.id) : undefined));
      if (action === "save-quiz") return ok(await saveQuiz(courseId, body, body.id ? Number(body.id) : undefined));
      if (action === "save-assignment") return ok(await saveAssignment(courseId, body, body.id ? Number(body.id) : undefined));
      if (action === "save-question") return ok(await saveQuestion(Number(body.quizId), body, body.id ? Number(body.id) : undefined));
      return ok({ deleted: await itemActions[action](Number(body.id)) });
    }
    if (action === "questions") {
      return ok(await listQuestions(Number(body.quizId)));
    }
    if (action === "curriculum") {
      const id = Number(body.courseId || body.id);
      const course = await getCourse(id);
      if (!course) return fail("Course not found", 404);
      if (!(await canViewCourse((await learningActor()).viewer, course))) return fail("Forbidden", 403);
      return ok(await listCurriculum(id));
    }
    return fail("Unknown action", 400);
  } catch (error) {
    return learningFailure(error);
  }
}

async function getSectionCourse(id: number): Promise<number> {
  const row = await (await import("@/lib/db")).getDb().one("SELECT course_id FROM ry_learning_sections WHERE id=$1", validateLearningId(id, "Section"));
  return Number(row?.course_id || 0);
}

async function findItemCourse(action: string, id: number): Promise<number> {
  const table = action.includes("lesson") ? "ry_learning_lessons" : action.includes("quiz") || action.includes("question") ? "ry_learning_quizzes" : "ry_learning_assignments";
  const query = action.includes("question")
    ? "SELECT q.course_id FROM ry_learning_questions qq JOIN ry_learning_quizzes q ON q.id=qq.quiz_id WHERE qq.id=$1"
    : `SELECT course_id FROM ${table} WHERE id=$1`;
  const row = await (await import("@/lib/db")).getDb().one(query, id);
  return Number(row?.course_id || 0);
}
