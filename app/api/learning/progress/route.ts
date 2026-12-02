import { ok, fail, readBody } from "@/lib/api";
import { learningActor, learningFailure, requireLearningUser } from "@/lib/learning/api-guard";
import { canViewCourse, isEnrolled } from "@/lib/learning/access";
import { getCourse } from "@/lib/learning/courses";
import { listCurriculum } from "@/lib/learning/curriculum";
import { gradeManualAttempt, gradeSubmission, listAssignmentsForCourse, listQuizAttempts, listSubmissions, startAttempt, submitAssignment, submitAttempt } from "@/lib/learning/assessment";
import { deleteEnrollment, enrollUser, listCertificates, listEnrollments, markItemComplete, resetProgress, revokeCertificate, updateEnrollment, verifyCertificate } from "@/lib/learning/progress";
import { myLearningDashboard } from "@/lib/learning/addons";
import { getDb } from "@/lib/db";
import { validateLearningId } from "@/lib/learning/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "dashboard";
  const { viewer, user } = await learningActor();
  try {
    if (action === "enrollments") {
      if (!viewer.admin && !viewer.instructor && !user) return fail("Unauthorized", 401);
      return ok(await listEnrollments({
        courseId: Number(url.searchParams.get("courseId")) || undefined,
        userId: viewer.admin || viewer.instructor ? Number(url.searchParams.get("userId")) || undefined : user?.id,
        status: url.searchParams.get("status") || undefined,
        limit: Number(url.searchParams.get("limit")) || undefined,
        offset: Number(url.searchParams.get("offset")) || undefined,
      }));
    }
    if (action === "certificates") return ok(await listCertificates({ userId: Number(url.searchParams.get("userId")) || undefined, courseId: Number(url.searchParams.get("courseId")) || undefined }));
    if (action === "verify-certificate") return ok(await verifyCertificate(url.searchParams.get("uid") || ""));
    if (action === "attempts") return ok(await listQuizAttempts(Number(url.searchParams.get("quizId")), Number(user?.id || 0)));
    if (action === "submissions") {
      const assignmentId = Number(url.searchParams.get("assignmentId"));
      if (!viewer.admin && !viewer.instructor) return fail("Forbidden", 403);
      return ok(await listSubmissions(assignmentId));
    }
    if (action === "assignments") return ok(await listAssignmentsForCourse(Number(url.searchParams.get("courseId"))));
    if (action === "dashboard") {
      if (!user) return ok({ enrollments: [], certificates: [], notifications: [], wishlist: [] });
      return ok(await myLearningDashboard(Number(user.id)));
    }
    if (action === "curriculum") {
      const course = await getCourse(Number(url.searchParams.get("courseId")));
      if (!course || !(await canViewCourse(viewer, course))) return fail("Forbidden", 403);
      return ok(await listCurriculum(Number(course.id)));
    }
    if (action === "lesson-notes") {
      const gate = await requireLearningUser();
      if (gate.res) return gate.res;
      const { listLessonNotes } = await import("@/lib/learning/addons");
      return ok(await listLessonNotes(Number(gate.user.id), Number(url.searchParams.get("lessonId")) || undefined));
    }
    return fail("Unknown action", 400);
  } catch (error) {
    return learningFailure(error);
  }
}

export async function POST(req: Request) {
  const body = await readBody(req);
  const action = String(body.action || "");
  try {
    const gate = await requireLearningUser();
    if (gate.res) return gate.res;
    const userId = Number(gate.user.id);
    if (action === "enroll") {
      const course = await getCourse(Number(body.courseId));
      if (!course) return fail("Course not found", 404);
      if (!(await canViewCourse(gate.viewer, course))) return fail("Forbidden", 403);
      if (!(await isEnrolled(userId, Number(course.id)))) await enrollUser(Number(course.id), userId, { source: body.source || "manual" });
      return ok({ enrolled: true, courseId: Number(course.id) }, 201);
    }
    if (action === "update-enrollment") {
      if (!gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      return ok(await updateEnrollment(Number(body.id), body));
    }
    if (action === "delete-enrollment") {
      if (!gate.viewer.admin) return fail("Forbidden", 403);
      return ok({ deleted: await deleteEnrollment(Number(body.id)) });
    }
    if (action === "reset-progress") {
      const enrollment = await getDb().one("SELECT * FROM ry_learning_enrollments WHERE id=$1", Number(body.enrollmentId));
      if (!enrollment) return fail("Enrollment not found", 404);
      if (Number(enrollment.user_id) !== userId && !gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      await resetProgress(Number(body.enrollmentId));
      return ok({ reset: true });
    }
    if (action === "complete-lesson") {
      const enrollment = await getDb().one("SELECT * FROM ry_learning_enrollments WHERE user_id=$1 AND course_id=(SELECT course_id FROM ry_learning_lessons WHERE id=$2)", userId, Number(body.lessonId));
      if (!enrollment) return fail("You are not enrolled in this course.", 403);
      return ok(await markItemComplete(Number(enrollment.id), "lesson", Number(body.lessonId), "completed", 0, Number(body.timeSeconds) || 0));
    }
    if (action === "start-attempt") {
      const enrollment = await getDb().one("SELECT * FROM ry_learning_enrollments WHERE user_id=$1 AND course_id=(SELECT course_id FROM ry_learning_quizzes WHERE id=$2)", userId, Number(body.quizId));
      if (!enrollment) return fail("You are not enrolled in this course.", 403);
      return ok(await startAttempt(Number(body.quizId), Number(enrollment.id), userId), 201);
    }
    if (action === "submit-attempt") return ok(await submitAttempt(Number(body.attemptId), body.answers || {}));
    if (action === "grade-attempt") {
      if (!gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      return ok(await gradeManualAttempt(Number(body.attemptId), body.awards || {}, userId));
    }
    if (action === "submit-assignment") {
      const enrollment = await getDb().one("SELECT * FROM ry_learning_enrollments WHERE user_id=$1 AND course_id=(SELECT course_id FROM ry_learning_assignments WHERE id=$2)", userId, Number(body.assignmentId));
      if (!enrollment) return fail("You are not enrolled in this course.", 403);
      return ok(await submitAssignment(Number(body.assignmentId), Number(enrollment.id), userId, String(body.content || ""), Array.isArray(body.attachments) ? body.attachments : []), 201);
    }
    if (action === "grade-assignment") {
      if (!gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      return ok(await gradeSubmission(Number(body.submissionId), Number(body.mark), String(body.feedback || "")));
    }
    if (action === "certificate-revoke") {
      if (!gate.viewer.admin) return fail("Forbidden", 403);
      return ok({ revoked: await revokeCertificate(Number(body.id)) });
    }
    if (action === "notify-read") {
      await getDb().execute("UPDATE ry_learning_notifications SET status='read' WHERE id=$1 AND user_id=$2", validateLearningId(body.id, "Notification"), userId);
      return ok({ read: true });
    }
    if (action === "save-note") {
      const { saveLessonNote } = await import("@/lib/learning/addons");
      return ok(await saveLessonNote(Number(body.lessonId), userId, String(body.content || "")));
    }
    return fail("Unknown action", 400);
  } catch (error) {
    return learningFailure(error);
  }
}
