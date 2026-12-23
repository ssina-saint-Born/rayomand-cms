import { getDb, now, withTransaction } from "@/lib/db";
import { LearningValidationError, validateLearningId, validateNumber, validateSubmissionStatus, validateText } from "./types";
import { markItemComplete, queueLearningEmail, queueLearningNotification, queueLearningSms } from "./progress";

interface QuestionRow {
  id: number;
  title: string;
  type: string;
  options: string[];
  correct_answer: string;
  points: number;
  required: number;
  meta: Record<string, any>;
}

function normalizeAnswer(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => String(item).trim().toLowerCase()).sort().join("|");
  if (value === true) return "true";
  if (value === false) return "false";
  return String(value ?? "").trim().toLowerCase();
}

function correctFor(question: QuestionRow): string[] {
  if (question.type === "multiple" || question.type === "matching" || question.type === "ordering") {
    const value = question.correct_answer;
    if (Array.isArray(value)) return (value as unknown[]).map((item: unknown) => String(item));
    try { const parsed = JSON.parse(value); if (Array.isArray(parsed)) return parsed.map((item) => String(item)); } catch { /* fall through */ }
    return value.split("|").map((item) => item.trim()).filter(Boolean);
  }
  return [question.correct_answer];
}

function gradeQuestion(question: QuestionRow, answer: unknown, negative: boolean, partial: boolean): { awarded: number; correct: boolean } {
  const points = Number(question.points || 0);
  const expected = correctFor(question);
  if (question.type === "essay" || question.type === "short_answer") {
    const text = String(answer ?? "").trim().toLowerCase();
    if (!expected.length || !expected[0]) return { awarded: 0, correct: false };
    const ok = expected.some((item) => text.includes(item.trim().toLowerCase()));
    return { awarded: ok ? points : 0, correct: ok };
  }
  if (question.type === "multiple") {
    const given = Array.isArray(answer) ? answer.map((item) => String(item)) : [String(answer ?? "")];
    const expectedSet = new Set(expected);
    const givenSet = new Set(given);
    const hit = [...givenSet].filter((item) => expectedSet.has(item)).length;
    const miss = [...givenSet].filter((item) => !expectedSet.has(item)).length;
    if (partial && expectedSet.size > 0) {
      const ratio = Math.max(0, (hit - miss) / expectedSet.size);
      return { awarded: Math.round(points * ratio * 100) / 100, correct: hit === expectedSet.size && miss === 0 };
    }
    const ok = hit === expectedSet.size && miss === 0;
    return { awarded: ok ? points : (negative ? -points : 0), correct: ok };
  }
  if (question.type === "ordering" || question.type === "matching") {
    const ok = normalizeAnswer(answer) === normalizeAnswer(expected);
    return { awarded: ok ? points : (negative ? -points : 0), correct: ok };
  }
  const ok = normalizeAnswer(answer) === normalizeAnswer(expected[0]);
  return { awarded: ok ? points : (negative ? -points : 0), correct: ok };
}

export async function getQuizForAttempt(quizId: number): Promise<any> {
  const quiz = await getDb().one("SELECT * FROM ry_learning_quizzes WHERE id=$1", validateLearningId(quizId, "Quiz"));
  if (!quiz) throw new LearningValidationError("Quiz not found.");
  return quiz;
}

export async function listQuizAttempts(quizId: number, userId: number): Promise<any[]> {
  return getDb().many("SELECT * FROM ry_learning_quiz_attempts WHERE quiz_id=$1 AND user_id=$2 ORDER BY id DESC", quizId, userId);
}

export async function startAttempt(quizId: number, enrollmentId: number, userId: number): Promise<any> {
  const quiz = await getQuizForAttempt(quizId);
  if (quiz.status !== "published") throw new LearningValidationError("This quiz is not published.");
  const count = await getDb().one("SELECT COUNT(*)::int AS total FROM ry_learning_quiz_attempts WHERE quiz_id=$1 AND user_id=$2", quizId, userId);
  if (Number(quiz.max_attempts) > 0 && Number(count?.total || 0) >= Number(quiz.max_attempts)) {
    throw new LearningValidationError("You have reached the maximum number of attempts.");
  }
  const row = await getDb().one(
    "INSERT INTO ry_learning_quiz_attempts (quiz_id,enrollment_id,user_id,answers,status,started_at) VALUES ($1,$2,$3,'{}'::jsonb,'in_progress',$4) RETURNING *",
    validateLearningId(quizId, "Quiz"), validateLearningId(enrollmentId, "Enrollment"), validateLearningId(userId, "User"), now(),
  );
  return row;
}

export async function submitAttempt(attemptId: number, answers: Record<string, unknown>): Promise<any> {
  const attempt = await getDb().one("SELECT * FROM ry_learning_quiz_attempts WHERE id=$1", validateLearningId(attemptId, "Attempt"));
  if (!attempt) throw new LearningValidationError("Attempt not found.");
  if (attempt.status !== "in_progress") throw new LearningValidationError("This attempt was already submitted.");
  const quiz = await getQuizForAttempt(Number(attempt.quiz_id));
  const questions = await getDb().many("SELECT * FROM ry_learning_questions WHERE quiz_id=$1 ORDER BY position,id", quiz.id) as QuestionRow[];
  if (!questions.length) throw new LearningValidationError("This quiz has no questions.");
  const negative = !!Number(quiz.negative_marking);
  const partial = !!Number(quiz.partial_marking);
  let score = 0;
  let maxScore = 0;
  const breakdown: Record<string, any> = {};
  let needsManual = false;
  for (const question of questions) {
    maxScore += Number(question.points || 0);
    const answer = answers?.[String(question.id)];
    if (question.type === "essay") needsManual = true;
    const graded = gradeQuestion(question, answer, negative, partial);
    score += graded.awarded;
    breakdown[String(question.id)] = { answer, awarded: graded.awarded, correct: graded.correct, type: question.type };
  }
  if (negative) score = Math.max(0, score);
  const percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
  const passed = percentage >= Number(quiz.pass_grade || 70);
  const status = needsManual && Number(quiz.manual_review) ? "needs_review" : "completed";
  return withTransaction(async () => {
    await getDb().execute(
      "UPDATE ry_learning_quiz_attempts SET answers=$1::jsonb,score=$2,max_score=$3,percentage=$4,status=$5,completed_at=$6 WHERE id=$7",
      JSON.stringify(breakdown), score, maxScore, percentage, status, now(), attempt.id,
    );
    await markItemComplete(Number(attempt.enrollment_id), "quiz", Number(quiz.id), passed ? "passed" : "failed", percentage, 0);
    await queueLearningEmail("quiz_graded", Number(attempt.user_id), { quiz_name: quiz.title, earned_marks: `${score}/${maxScore}`, student_name: String(attempt.user_id) });
    await queueLearningNotification(Number(attempt.user_id), "quiz_graded", "Quiz graded", `${quiz.title}: ${percentage}%`, "");
    return getDb().one("SELECT * FROM ry_learning_quiz_attempts WHERE id=$1", attempt.id);
  });
}

export async function gradeManualAttempt(attemptId: number, awards: Record<string, number>, reviewerId: number): Promise<any> {
  const attempt = await getDb().one("SELECT * FROM ry_learning_quiz_attempts WHERE id=$1", validateLearningId(attemptId, "Attempt"));
  if (!attempt) throw new LearningValidationError("Attempt not found.");
  if (attempt.status !== "needs_review") throw new LearningValidationError("This attempt does not require manual review.");
  const quiz = await getQuizForAttempt(Number(attempt.quiz_id));
  const questions = await getDb().many("SELECT * FROM ry_learning_questions WHERE quiz_id=$1", quiz.id) as QuestionRow[];
  const breakdown = typeof attempt.answers === "string" ? JSON.parse(attempt.answers) : attempt.answers || {};
  let score = 0;
  let maxScore = 0;
  for (const question of questions) {
    maxScore += Number(question.points || 0);
    const entry = breakdown[String(question.id)] || { answer: null };
    if (question.type === "essay") {
      const awarded = validateNumber(awards[String(question.id)], "Awarded mark", 0, Number(question.points || 0), 0);
      entry.awarded = awarded;
      entry.correct = awarded >= Number(question.points || 0);
      entry.reviewed_by = reviewerId;
    }
    score += Number(entry.awarded || 0);
    breakdown[String(question.id)] = entry;
  }
  const percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
  const passed = percentage >= Number(quiz.pass_grade || 70);
  return withTransaction(async () => {
    await getDb().execute(
      "UPDATE ry_learning_quiz_attempts SET answers=$1::jsonb,score=$2,max_score=$3,percentage=$4,status='completed',completed_at=$5 WHERE id=$6",
      JSON.stringify(breakdown), score, maxScore, percentage, now(), attempt.id,
    );
    await markItemComplete(Number(attempt.enrollment_id), "quiz", Number(quiz.id), passed ? "passed" : "failed", percentage, 0);
    return getDb().one("SELECT * FROM ry_learning_quiz_attempts WHERE id=$1", attempt.id);
  });
}

export async function submitAssignment(assignmentId: number, enrollmentId: number, userId: number, content: string, attachments: string[]): Promise<any> {
  const row = await getDb().one(
    `INSERT INTO ry_learning_assignment_submissions (assignment_id,enrollment_id,user_id,content,attachments,status,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,'submitted',$6,$6) RETURNING *`,
    validateLearningId(assignmentId, "Assignment"), validateLearningId(enrollmentId, "Enrollment"), validateLearningId(userId, "User"),
    validateText(content, "Submission", 50000, false), JSON.stringify(attachments.slice(0, 20)), now(),
  );
  await markItemComplete(enrollmentId, "assignment", assignmentId, "submitted", 0, 0);
  const assignment = await getDb().one("SELECT * FROM ry_learning_assignments WHERE id=$1", assignmentId);
  await queueLearningNotification(userId, "assignment_submitted", "Assignment submitted", `Your submission for ${assignment?.title || "assignment"} was received.`, "");
  return row;
}

export async function listAssignmentsForCourse(courseId: number): Promise<any[]> {
  return getDb().many("SELECT * FROM ry_learning_assignments WHERE course_id=$1 ORDER BY position,id", validateLearningId(courseId, "Course"));
}

export async function listSubmissions(assignmentId: number): Promise<any[]> {
  return getDb().many(
    "SELECT s.*,u.username,u.display_name FROM ry_learning_assignment_submissions s JOIN users u ON u.id=s.user_id WHERE s.assignment_id=$1 ORDER BY s.id DESC",
    validateLearningId(assignmentId, "Assignment"),
  );
}

export async function gradeSubmission(submissionId: number, mark: number, feedback: string): Promise<any> {
  const submission = await getDb().one("SELECT * FROM ry_learning_assignment_submissions WHERE id=$1", validateLearningId(submissionId, "Submission"));
  if (!submission) throw new LearningValidationError("Submission not found.");
  const assignment = await getDb().one("SELECT * FROM ry_learning_assignments WHERE id=$1", submission.assignment_id);
  const numeric = validateNumber(mark, "Mark", 0, Number(assignment?.total_mark || 100), 0);
  await getDb().execute(
    "UPDATE ry_learning_assignment_submissions SET mark=$1,feedback=$2,status=$3,updated_at=$4 WHERE id=$5",
    numeric, validateText(feedback, "Feedback", 10000, false), validateSubmissionStatus("graded"), now(), submissionId,
  );
  const percent = Number(assignment?.total_mark || 100) > 0 ? (numeric / Number(assignment.total_mark)) * 100 : 0;
  await markItemComplete(Number(submission.enrollment_id), "assignment", Number(submission.assignment_id), percent >= Number(assignment?.pass_mark || 70) ? "graded" : "needs_revision", percent, 0);
  await queueLearningEmail("assignment_graded", Number(submission.user_id), { earned_marks: `${numeric}/${assignment?.total_mark || 100}`, course_name: "" });
  queueLearningSms(Number(submission.user_id), "assignment_graded", "Assignment graded", `Your assignment was graded (${numeric}/${Number(assignment?.total_mark || 100)}).`);
  return getDb().one("SELECT * FROM ry_learning_assignment_submissions WHERE id=$1", submissionId);
}
