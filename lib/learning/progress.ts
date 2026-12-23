import { createHash } from "node:crypto";
import { getDb, now, withTransaction } from "@/lib/db";
import { getCourse } from "./courses";
import { getLearningSettings } from "./settings";
import { LearningValidationError, validateEnrollmentStatus, validateLearningId, validateNumber, validateText } from "./types";
import { loadSmsSubsystemHooks, notifySubsystemSmsAsync } from "@/lib/sms/subsystem-hooks";
import { redactSecrets } from "@/lib/sms/ssrf";

export async function listEnrollments(options: { courseId?: number; userId?: number; status?: string; limit?: number; offset?: number } = {}): Promise<{ items: any[]; total: number }> {
  const clauses: string[] = [];
  const values: unknown[] = [];
  if (options.courseId) { values.push(options.courseId); clauses.push(`e.course_id=$${values.length}`); }
  if (options.userId) { values.push(options.userId); clauses.push(`e.user_id=$${values.length}`); }
  if (options.status) { values.push(options.status); clauses.push(`e.status=$${values.length}`); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const total = await getDb().one(`SELECT COUNT(*)::int AS total FROM ry_learning_enrollments e ${where}`, ...values);
  const items = await getDb().many(
    `SELECT e.*,c.title AS course_title,c.slug AS course_slug,u.username,u.display_name,u.email
     FROM ry_learning_enrollments e JOIN ry_learning_courses c ON c.id=e.course_id JOIN users u ON u.id=e.user_id
     ${where} ORDER BY e.id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    ...values, Math.min(options.limit || 50, 200), Math.max(options.offset || 0, 0),
  );
  return { items, total: Number(total?.total || 0) };
}

export async function getEnrollment(userId: number, courseId: number): Promise<any | null> {
  return getDb().one("SELECT * FROM ry_learning_enrollments WHERE user_id=$1 AND course_id=$2", userId, courseId);
}

export async function enrollUser(courseId: number, userId: number, options: { status?: string; source?: string; orderId?: number | null; bundleId?: number | null; expiresAt?: string } = {}): Promise<any> {
  const cid = validateLearningId(courseId, "Course");
  const uid = validateLearningId(userId, "User");
  const course = await getCourse(cid);
  if (!course) throw new LearningValidationError("Course not found.");
  const existing = await getEnrollment(uid, cid);
  if (existing) {
    await getDb().execute(
      "UPDATE ry_learning_enrollments SET status=$1,source=$2,order_id=$3,bundle_id=$4,expires_at=$5,updated_at=$6 WHERE id=$7",
      validateEnrollmentStatus(options.status || "active"), options.source || "manual", options.orderId || null,
      options.bundleId || null, validateText(options.expiresAt, "Expiry", 40, false), now(), existing.id,
    );
    return getDb().one("SELECT * FROM ry_learning_enrollments WHERE id=$1", existing.id);
  }
  const settings = await getLearningSettings();
  if (settings.enableGiftCourses && options.source === "gift") {
    // Gift enrollment is intentionally equivalent to a normal active enrollment.
  }
  const row = await getDb().one(
    `INSERT INTO ry_learning_enrollments (course_id,user_id,status,source,order_id,bundle_id,expires_at,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING *`,
    cid, uid, validateEnrollmentStatus(options.status || "active"), options.source || "manual", options.orderId || null,
    options.bundleId || null, validateText(options.expiresAt, "Expiry", 40, false), now(),
  );
  await queueLearningNotification(uid, "enrollment", "Course enrollment", `You were enrolled in ${course.title}.`, `/learn/${course.slug}`);
  await queueLearningEmail("enrollment", uid, { course_name: course.title, student_name: String(userId) });
  return row;
}

export async function updateEnrollment(id: number, input: { status?: string; expiresAt?: string; progress?: number }): Promise<any> {
  const eid = validateLearningId(id, "Enrollment");
  const current = await getDb().one("SELECT * FROM ry_learning_enrollments WHERE id=$1", eid);
  if (!current) throw new LearningValidationError("Enrollment not found.");
  await getDb().execute(
    "UPDATE ry_learning_enrollments SET status=$1,expires_at=$2,progress=$3,completed_at=$4,updated_at=$5 WHERE id=$6",
    input.status ? validateEnrollmentStatus(input.status) : current.status,
    input.expiresAt !== undefined ? validateText(input.expiresAt, "Expiry", 40, false) : current.expires_at,
    input.progress !== undefined ? validateNumber(input.progress, "Progress", 0, 100, 0) : current.progress,
    input.status === "completed" && !current.completed_at ? now() : current.completed_at,
    now(), eid,
  );
  return getDb().one("SELECT * FROM ry_learning_enrollments WHERE id=$1", eid);
}

export async function deleteEnrollment(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_learning_enrollments WHERE id=$1", validateLearningId(id, "Enrollment"));
  return result.changes > 0;
}

export async function resetProgress(enrollmentId: number): Promise<void> {
  const eid = validateLearningId(enrollmentId, "Enrollment");
  await getDb().execute("DELETE FROM ry_learning_progress WHERE enrollment_id=$1", eid);
  await getDb().execute("DELETE FROM ry_learning_quiz_attempts WHERE enrollment_id=$1", eid);
  await getDb().execute("DELETE FROM ry_learning_assignment_submissions WHERE enrollment_id=$1", eid);
  await getDb().execute("UPDATE ry_learning_enrollments SET progress=0,status='active',completed_at='',updated_at=$2 WHERE id=$1", eid, now());
  await getDb().execute("DELETE FROM ry_learning_gradebooks WHERE user_id=(SELECT user_id FROM ry_learning_enrollments WHERE id=$1) AND course_id=(SELECT course_id FROM ry_learning_enrollments WHERE id=$1)", eid);
}

export async function markItemComplete(enrollmentId: number, itemType: string, itemId: number, status = "completed", score = 0, timeSeconds = 0): Promise<any> {
  const eid = validateLearningId(enrollmentId, "Enrollment");
  const enrollment = await getDb().one("SELECT * FROM ry_learning_enrollments WHERE id=$1", eid);
  if (!enrollment) throw new LearningValidationError("Enrollment not found.");
  const type = ["lesson", "quiz", "assignment"].includes(itemType) ? itemType : "lesson";
  await getDb().execute(
    `INSERT INTO ry_learning_progress (enrollment_id,item_type,item_id,status,score,time_seconds,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (enrollment_id,item_type,item_id) DO UPDATE SET status=EXCLUDED.status,score=EXCLUDED.score,time_seconds=EXCLUDED.time_seconds,updated_at=EXCLUDED.updated_at`,
    eid, type, validateLearningId(itemId, "Item"), validateText(status, "Status", 40, false) || "completed",
    validateNumber(score, "Score", 0, 100000, 0), validateNumber(timeSeconds, "Time", 0, 10000000, 0), now(),
  );
  await refreshProgress(eid);
  return getDb().one("SELECT * FROM ry_learning_progress WHERE enrollment_id=$1 AND item_type=$2 AND item_id=$3", eid, type, itemId);
}

export async function refreshProgress(enrollmentId: number): Promise<void> {
  const enrollment = await getDb().one("SELECT * FROM ry_learning_enrollments WHERE id=$1", enrollmentId);
  if (!enrollment) return;
  const lessons = await getDb().one("SELECT COUNT(*)::int AS total FROM ry_learning_lessons WHERE course_id=$1 AND status='published'", enrollment.course_id);
  const quizzes = await getDb().one("SELECT COUNT(*)::int AS total FROM ry_learning_quizzes WHERE course_id=$1 AND status='published'", enrollment.course_id);
  const assignments = await getDb().one("SELECT COUNT(*)::int AS total FROM ry_learning_assignments WHERE course_id=$1 AND status='published'", enrollment.course_id);
  const done = await getDb().one("SELECT COUNT(*)::int AS total FROM ry_learning_progress WHERE enrollment_id=$1 AND status IN ('completed','passed','graded')", enrollmentId);
  const total = Number(lessons?.total || 0) + Number(quizzes?.total || 0) + Number(assignments?.total || 0);
  const percent = total > 0 ? Math.min(100, Math.round((Number(done?.total || 0) / total) * 100)) : 0;
  const course = await getCourse(Number(enrollment.course_id));
  const completed = total > 0 && percent >= 100;
  await getDb().execute(
    "UPDATE ry_learning_enrollments SET progress=$1,status=$2,completed_at=$3,updated_at=$4 WHERE id=$5",
    percent, completed ? "completed" : (enrollment.status === "completed" ? "active" : enrollment.status),
    completed && !enrollment.completed_at ? now() : enrollment.completed_at, now(), enrollmentId,
  );
  if (completed && course) {
    const scale = await getDb().one("SELECT grade_name FROM ry_learning_grade_scales WHERE $1 BETWEEN percent_from AND percent_to ORDER BY position LIMIT 1", percent);
    const grade = scale?.grade_name || "";
    await getDb().execute(
      `INSERT INTO ry_learning_gradebooks (course_id,user_id,total_mark,grade,updated_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (course_id,user_id) DO UPDATE SET total_mark=EXCLUDED.total_mark,grade=EXCLUDED.grade,updated_at=EXCLUDED.updated_at`,
      enrollment.course_id, enrollment.user_id, percent, grade, now(),
    );
    await issueCertificate(Number(enrollment.user_id), Number(enrollment.course_id), grade);
    await queueLearningNotification(Number(enrollment.user_id), "course_completed", "Course completed", `You completed ${course.title}.`, `/learn/${course.slug}`);
    await queueLearningEmail("course_completed", Number(enrollment.user_id), { course_name: course.title, student_name: String(enrollment.user_id), grade });
  }
}

export async function issueCertificate(userId: number, courseId: number, grade = ""): Promise<any> {
  const settings = await getLearningSettings();
  if (!settings.enableCertificates) return null;
  const existing = await getDb().one("SELECT * FROM ry_learning_certificates WHERE user_id=$1 AND course_id=$2 AND revoked=0", userId, courseId);
  if (existing) return existing;
  const course = await getCourse(courseId);
  const user = await getDb().one("SELECT username,display_name,email FROM users WHERE id=$1", userId);
  if (!course || !user || !course.certificate_enabled) return null;
  const uid = createHash("sha256").update(`${userId}:${courseId}:${Date.now()}`).digest("hex").slice(0, 24).toUpperCase();
  const row = await getDb().one(
    `INSERT INTO ry_learning_certificates (certificate_uid,course_id,user_id,learner_name,course_title,grade,issued_at,template,signature_name,meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'classic','',$8) RETURNING *`,
    uid, courseId, userId, user.display_name || user.username, course.title, grade, now(), JSON.stringify({ learner_email: user.email || "" }),
  );
  await queueLearningNotification(userId, "certificate_issued", "Certificate issued", `Your certificate for ${course.title} is ready.`, `/learning/certificates/${uid}`);
  await queueLearningEmail("certificate_issued", userId, { course_name: course.title, student_name: user.display_name || user.username, certificate_url: `/learning/certificates/${uid}` });
  return row;
}

export async function listCertificates(options: { userId?: number; courseId?: number } = {}): Promise<any[]> {
  const clauses: string[] = ["revoked=0"];
  const values: unknown[] = [];
  if (options.userId) { values.push(options.userId); clauses.push(`user_id=$${values.length}`); }
  if (options.courseId) { values.push(options.courseId); clauses.push(`course_id=$${values.length}`); }
  return getDb().many(`SELECT * FROM ry_learning_certificates WHERE ${clauses.join(" AND ")} ORDER BY id DESC`, ...values);
}

export async function verifyCertificate(uid: string): Promise<any | null> {
  const row = await getDb().one("SELECT * FROM ry_learning_certificates WHERE certificate_uid=$1 AND revoked=0", uid);
  return row || null;
}

export async function revokeCertificate(id: number): Promise<boolean> {
  const result = await getDb().execute("UPDATE ry_learning_certificates SET revoked=1 WHERE id=$1", validateLearningId(id, "Certificate"));
  return result.changes > 0;
}

export async function queueLearningNotification(userId: number, type: string, title: string, content: string, permalink: string): Promise<void> {
  const settings = await getLearningSettings();
  if (!settings.enableNotifications) return;
  const pref = await getDb().one("SELECT opt_in FROM ry_learning_notification_preferences WHERE user_id=$1 AND channel='onsite' AND trigger_name=$2", userId, type);
  if (pref && !Number(pref.opt_in)) return;
  await getDb().execute(
    "INSERT INTO ry_learning_notifications (user_id,type,title,content,status,permalink,created_at) VALUES ($1,$2,$3,$4,'unread',$5,$6)",
    userId, type, title, content, permalink, now(),
  );
  queueLearningSms(userId, type, title, content);
}

// Opt-in LMS SMS helper: resolves the sms-channel preference asynchronously so
// the LMS database write above never waits on preference/config/SMS work.
export function queueLearningSms(userId: number, triggerName: string, title: string, content: string): void {
  void (async () => {
    try {
      const hooks = await loadSmsSubsystemHooks();
      if (!hooks.lms) return;
      const pref = await getDb().one(
        "SELECT opt_in FROM ry_learning_notification_preferences WHERE user_id=$1 AND channel='sms' AND trigger_name=$2",
        userId, triggerName,
      );
      const optedIn = !!pref && Number(pref.opt_in) === 1;
      if (hooks.lmsRequireExplicitOptIn) {
        if (!optedIn) return;
      } else if (pref && Number(pref.opt_in) === 0) {
        return;
      }
      notifySubsystemSmsAsync({ subsystem: "lms", userId, title, body: content, eventKey: triggerName });
    } catch (e: any) {
      console.error("[rayomand:sms-hooks] lms precheck failed:", redactSecrets(String(e?.message || e || "unknown error")));
    }
  })();
}

export async function queueLearningEmail(trigger: string, userId: number, values: Record<string, string | number> = {}): Promise<void> {
  const settings = await getLearningSettings();
  if (!settings.enableEmailQueue) return;
  const template = await getDb().one("SELECT * FROM ry_learning_email_templates WHERE trigger_name=$1", trigger);
  if (!template || !Number(template.enabled)) return;
  const pref = await getDb().one("SELECT opt_in FROM ry_learning_notification_preferences WHERE user_id=$1 AND channel='email' AND trigger_name=$2", userId, trigger);
  if (pref && !Number(pref.opt_in)) return;
  const user = await getDb().one("SELECT email,username,display_name FROM users WHERE id=$1", userId);
  if (!user?.email) return;
  const interpolate = (text: string) => text.replace(/\{(\w+)\}/g, (token, key) => values[key] == null ? token : String(values[key]));
  await getDb().execute(
    "INSERT INTO ry_learning_email_queue (to_email,subject,body,status,attempts,created_at) VALUES ($1,$2,$3,'pending',0,$4)",
    user.email, interpolate(template.subject), interpolate(template.body), now(),
  );
}
