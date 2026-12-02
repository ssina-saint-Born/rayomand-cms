import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const envText = readFileSync(new URL("../.env", import.meta.url), "utf8");
const line = envText.split(/\r?\n/).find((row) => row.startsWith("DATABASE_URL=")) || "";
const url = line.slice("DATABASE_URL=".length).trim().replace(/^"|"$/g, "");
process.env.DATABASE_URL = url;

const { getDb, now, closeDb } = await import("../lib/db.ts");
const { saveCourse, getCourse, listCourses, deleteCourse } = await import("../lib/learning/courses.ts");
const { saveSection, saveLesson, saveQuiz, saveQuestion, listCurriculum } = await import("../lib/learning/curriculum.ts");
const { enrollUser, markItemComplete, getEnrollment, listCertificates, resetProgress } = await import("../lib/learning/progress.ts");
const { startAttempt, submitAttempt, listQuizAttempts } = await import("../lib/learning/assessment.ts");
const { saveBundle, enrollInBundle, savePlan, subscribeUser, listSubscriptions, isDripUnlocked } = await import("../lib/learning/addons.ts");
const { getLearningSettings, saveLearningSettings, ensureLearningDefaults } = await import("../lib/learning/settings.ts");

const db = getDb();
const suffix = Date.now().toString().slice(-8);
let courseId = 0;

try {
  await ensureLearningDefaults();
  const defaults = await getLearningSettings();
  assert.equal(defaults.enabled, true);
  assert.equal(typeof defaults.coursesPerPage, "number");

  const course = await saveCourse({ title: `Smoke Course ${suffix}`, slug: `smoke-course-${suffix}`, status: "published", price: 100, tags: ["smoke", "test"], passingGrade: 60 }, undefined);
  courseId = Number(course.id);
  assert.equal(course.slug, `smoke-course-${suffix}`);
  assert.deepEqual(course.tags.sort(), ["smoke", "test"]);
  assert.ok((await listCourses({ search: `Smoke Course ${suffix}` })).total >= 1);

  const section = await saveSection(courseId, { title: "Module 1", position: 1 });
  const lesson = await saveLesson(courseId, { title: "Intro", slug: `intro-${suffix}`, sectionId: section.id, content: "Hello", position: 1 });
  const quiz = await saveQuiz(courseId, { title: "Check", slug: `check-${suffix}`, sectionId: section.id, passGrade: 50, position: 2 });
  const question = await saveQuestion(Number(quiz.id), { title: "2 + 2?", type: "short_answer", correctAnswer: "4", points: 10 });
  const curriculum = await listCurriculum(courseId);
  assert.equal(curriculum.sections[0].items.length, 2);

  const userRow = await db.one("INSERT INTO users (username,email,display_name,role,password_hash,created_at) VALUES ($1,$2,$3,'subscriber','x',$4) RETURNING id", `smoke-${suffix}`, `smoke-${suffix}@example.test`, `Smoke ${suffix}`, now());
  const userId = Number(userRow.id);
  const enrollment = await enrollUser(courseId, userId, { source: "manual" });
  assert.equal(enrollment.status, "active");
  await markItemComplete(Number(enrollment.id), "lesson", Number(lesson.id), "completed", 0, 30);
  const attempt = await startAttempt(Number(quiz.id), Number(enrollment.id), userId);
  const graded = await submitAttempt(Number(attempt.id), { [String(question.id)]: "4" });
  assert.equal(Number(graded.percentage), 100);
  assert.equal(Number(graded.score), 10);
  assert.equal((await listQuizAttempts(Number(quiz.id), userId)).length, 1);

  await markItemComplete(Number(enrollment.id), "quiz", Number(quiz.id), "passed", 100, 0);
  const updated = await getEnrollment(userId, courseId);
  assert.equal(Number(updated.progress), 100);
  assert.equal(updated.status, "completed");
  const certs = await listCertificates({ userId, courseId });
  assert.equal(certs.length, 1);
  const gradeRow = await db.one("SELECT * FROM ry_learning_gradebooks WHERE course_id=$1 AND user_id=$2", courseId, userId);
  assert.ok(gradeRow.grade);

  await resetProgress(Number(enrollment.id));
  const afterReset = await getEnrollment(userId, courseId);
  assert.equal(Number(afterReset.progress), 0);
  assert.equal(afterReset.status, "active");

  const bundle = await saveBundle({ title: `Bundle ${suffix}`, status: "published", courseIds: [courseId], price: 50 });
  const bundleResult = await enrollInBundle(Number(bundle.id), userId);
  assert.deepEqual(bundleResult.enrolled, [courseId]);

  const plan = await savePlan({ title: `Plan ${suffix}`, status: "active", paymentType: "recurring", recurringInterval: "month", regularPrice: 10, items: [{ objectType: "course", objectId: courseId }] });
  await subscribeUser(Number(plan.id), userId);
  assert.equal((await listSubscriptions(userId)).length, 1);

  assert.equal(isDripUnlocked({ drip_type: "none", drip_value: "" }, now(), now(), false).unlocked, true);
  assert.equal(isDripUnlocked({ drip_type: "after_prerequisite", drip_value: "" }, now(), now(), false).unlocked, false);
  assert.equal(isDripUnlocked({ drip_type: "after_prerequisite", drip_value: "" }, now(), now(), true).unlocked, true);

  await saveLearningSettings({ ...defaults, enableCertificates: false });
  assert.equal((await getLearningSettings()).enableCertificates, false);
  await saveLearningSettings(defaults);

  const invalid = await saveCourse({ title: "", slug: "bad" }, undefined).then(() => null).catch(() => "rejected");
  assert.equal(invalid, "rejected");
  const duplicate = await saveCourse({ title: "Dup", slug: `smoke-course-${suffix}` }, undefined).then(() => null).catch(() => "rejected");
  assert.equal(duplicate, "rejected");

  console.log("learning integration smoke passed");
} finally {
  if (courseId) await deleteCourse(courseId).catch(() => undefined);
  await db.execute("DELETE FROM ry_learning_bundles WHERE title LIKE $1", [`Bundle ${suffix}`]);
  await db.execute("DELETE FROM ry_learning_subscription_plans WHERE title LIKE $1", [`Plan ${suffix}`]);
  await db.execute("DELETE FROM users WHERE username LIKE $1", [`smoke-${suffix}`]);
  await closeDb();
}
