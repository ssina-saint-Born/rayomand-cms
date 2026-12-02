import { getDb, now } from "@/lib/db";
import { LearningValidationError, parseStringArray, validateDripType, validateLearningId, validateNumber, validateSlug, validateText } from "./types";

export async function listSections(courseId: number): Promise<any[]> {
  return getDb().many("SELECT * FROM ry_learning_sections WHERE course_id=$1 ORDER BY position,id", validateLearningId(courseId, "Course"));
}

export async function saveSection(courseId: number, input: { id?: number; title: string; summary?: string; position?: number }, existingId?: number): Promise<any> {
  const cid = validateLearningId(courseId, "Course");
  const title = validateText(input.title, "Title", 200);
  const position = validateNumber(input.position, "Position", 0, 100000, 0);
  const id = existingId || input.id;
  if (id) {
    await getDb().execute("UPDATE ry_learning_sections SET title=$1,summary=$2,position=$3 WHERE id=$4 AND course_id=$5", title, validateText(input.summary, "Summary", 1000, false), position, validateLearningId(id, "Section"), cid);
    return getDb().one("SELECT * FROM ry_learning_sections WHERE id=$1", id);
  }
  const row = await getDb().one("INSERT INTO ry_learning_sections (course_id,title,summary,position,created_at) VALUES ($1,$2,$3,$4,$5) RETURNING *", cid, title, validateText(input.summary, "Summary", 1000, false), position, now());
  return row;
}

export async function deleteSection(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_learning_sections WHERE id=$1", validateLearningId(id, "Section"));
  return result.changes > 0;
}

export async function listCurriculum(courseId: number): Promise<any> {
  const cid = validateLearningId(courseId, "Course");
  const sections = await listSections(cid);
  const [lessons, quizzes, assignments] = await Promise.all([
    getDb().many("SELECT * FROM ry_learning_lessons WHERE course_id=$1 ORDER BY position,id", cid),
    getDb().many("SELECT * FROM ry_learning_quizzes WHERE course_id=$1 ORDER BY position,id", cid),
    getDb().many("SELECT * FROM ry_learning_assignments WHERE course_id=$1 ORDER BY position,id", cid),
  ]);
  return {
    sections: sections.map((section) => ({
      ...section,
      items: [
        ...lessons.filter((item) => Number(item.section_id) === Number(section.id)).map((item) => ({ ...item, itemType: "lesson" })),
        ...quizzes.filter((item) => Number(item.section_id) === Number(section.id)).map((item) => ({ ...item, itemType: "quiz" })),
        ...assignments.filter((item) => Number(item.section_id) === Number(section.id)).map((item) => ({ ...item, itemType: "assignment" })),
      ].sort((a, b) => Number(a.position) - Number(b.position) || Number(a.id) - Number(b.id)),
    })),
    unsectioned: [
      ...lessons.filter((item) => !item.section_id).map((item) => ({ ...item, itemType: "lesson" })),
      ...quizzes.filter((item) => !item.section_id).map((item) => ({ ...item, itemType: "quiz" })),
      ...assignments.filter((item) => !item.section_id).map((item) => ({ ...item, itemType: "assignment" })),
    ].sort((a, b) => Number(a.position) - Number(b.position) || Number(a.id) - Number(b.id)),
  };
}

export async function saveLesson(courseId: number, input: any, existingId?: number): Promise<any> {
  const cid = validateLearningId(courseId, "Course");
  const title = validateText(input.title, "Title", 240);
  const slug = input.slug ? validateSlug(input.slug) : `${slugify(title)}-${Date.now()}`;
  const position = validateNumber(input.position, "Position", 0, 100000, 0);
  const duration = validateNumber(input.durationMinutes, "Duration", 0, 100000, 0);
  const dripType = validateDripType(input.dripType);
  const attachments = parseStringArray(input.attachments, "Attachments", 20);
  const sectionId = input.sectionId ? validateLearningId(input.sectionId, "Section") : null;
  const values = [
    title, slug, validateText(input.content, "Content", 200000, false), validateText(input.videoUrl, "Video URL", 1000, false),
    validateText(input.videoProvider, "Video provider", 80, false), JSON.stringify(attachments),
    validateText(input.type, "Type", 40, false) || "text", duration, position, input.isPreview ? 1 : 0,
    input.isFree ? 1 : 0, dripType, validateText(input.dripValue, "Drip value", 200, false),
    input.status === "draft" ? "draft" : "published", now(),
  ];
  if (existingId) {
    await getDb().execute(
      `UPDATE ry_learning_lessons SET title=$1,slug=$2,content=$3,video_url=$4,video_provider=$5,attachments=$6,type=$7,
       duration_minutes=$8,position=$9,is_preview=$10,is_free=$11,drip_type=$12,drip_value=$13,status=$14,section_id=$15,updated_at=$16 WHERE id=$17 AND course_id=$18`,
      ...values, sectionId, now(), validateLearningId(existingId, "Lesson"), cid,
    );
    return getDb().one("SELECT * FROM ry_learning_lessons WHERE id=$1", existingId);
  }
  const row = await getDb().one(
    `INSERT INTO ry_learning_lessons (course_id,section_id,title,slug,content,video_url,video_provider,attachments,type,duration_minutes,position,is_preview,is_free,drip_type,drip_value,status,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17) RETURNING *`,
    cid, sectionId, ...values,
  );
  return row;
}

function slugify(value: string): string {
  return value.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 160) || "item";
}

export async function deleteLesson(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_learning_lessons WHERE id=$1", validateLearningId(id, "Lesson"));
  await getDb().execute("DELETE FROM ry_learning_lesson_notes WHERE lesson_id=$1", id);
  return result.changes > 0;
}

export async function saveQuiz(courseId: number, input: any, existingId?: number): Promise<any> {
  const cid = validateLearningId(courseId, "Course");
  const title = validateText(input.title, "Title", 240);
  const slug = input.slug ? validateSlug(input.slug) : `${slugify(title)}-${Date.now()}`;
  const sectionId = input.sectionId ? validateLearningId(input.sectionId, "Section") : null;
  const numbers = [
    validateNumber(input.position, "Position", 0, 100000, 0),
    validateNumber(input.timeLimitMinutes, "Time limit", 0, 10000, 0),
    validateNumber(input.passGrade, "Pass grade", 0, 100, 70),
    validateNumber(input.maxAttempts, "Maximum attempts", 0, 1000, 0),
  ];
  const flags = [input.showAnswers ? 1 : 0, input.randomizeQuestions ? 1 : 0, input.negativeMarking ? 1 : 0, input.partialMarking ? 1 : 0, input.manualReview ? 1 : 0];
  const dripType = validateDripType(input.dripType);
  if (existingId) {
    await getDb().execute(
      `UPDATE ry_learning_quizzes SET title=$1,slug=$2,description=$3,section_id=$4,position=$5,time_limit_minutes=$6,pass_grade=$7,
       max_attempts=$8,show_answers=$9,randomize_questions=$10,negative_marking=$11,partial_marking=$12,manual_review=$13,
       drip_type=$14,drip_value=$15,status=$16,updated_at=$17 WHERE id=$18 AND course_id=$19`,
      title, slug, validateText(input.description, "Description", 20000, false), sectionId, ...numbers, ...flags,
      dripType, validateText(input.dripValue, "Drip value", 200, false), input.status === "draft" ? "draft" : "published", now(),
      validateLearningId(existingId, "Quiz"), cid,
    );
    return getDb().one("SELECT * FROM ry_learning_quizzes WHERE id=$1", existingId);
  }
  const row = await getDb().one(
    `INSERT INTO ry_learning_quizzes (course_id,section_id,title,slug,description,position,time_limit_minutes,pass_grade,max_attempts,show_answers,randomize_questions,negative_marking,partial_marking,manual_review,drip_type,drip_value,status,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18) RETURNING *`,
    cid, sectionId, title, slug, validateText(input.description, "Description", 20000, false), ...numbers, ...flags,
    dripType, validateText(input.dripValue, "Drip value", 200, false), input.status === "draft" ? "draft" : "published", now(),
  );
  return row;
}

export async function deleteQuiz(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_learning_quizzes WHERE id=$1", validateLearningId(id, "Quiz"));
  return result.changes > 0;
}

export async function listQuestions(quizId: number): Promise<any[]> {
  return getDb().many("SELECT * FROM ry_learning_questions WHERE quiz_id=$1 ORDER BY position,id", validateLearningId(quizId, "Quiz"));
}

export async function saveQuestion(quizId: number, input: any, existingId?: number): Promise<any> {
  const qid = validateLearningId(quizId, "Quiz");
  const title = validateText(input.title, "Question", 2000);
  const type = validateText(input.type, "Question type", 40, false) || "single";
  const options = Array.isArray(input.options) ? input.options.map((item: any) => validateText(item, "Option", 1000)) : [];
  const points = validateNumber(input.points, "Points", 0, 1000, 1);
  const position = validateNumber(input.position, "Position", 0, 100000, 0);
  const meta = input.meta && typeof input.meta === "object" ? input.meta : {};
  if (existingId) {
    await getDb().execute(
      `UPDATE ry_learning_questions SET title=$1,type=$2,options=$3::jsonb,correct_answer=$4,answer_explanation=$5,points=$6,position=$7,required=$8,meta=$9::jsonb WHERE id=$10 AND quiz_id=$11`,
      title, type, JSON.stringify(options), validateText(input.correctAnswer, "Correct answer", 2000, false),
      validateText(input.answerExplanation, "Explanation", 5000, false), points, position, input.required === false ? 0 : 1,
      JSON.stringify(meta), validateLearningId(existingId, "Question"), qid,
    );
    return getDb().one("SELECT * FROM ry_learning_questions WHERE id=$1", existingId);
  }
  const row = await getDb().one(
    `INSERT INTO ry_learning_questions (quiz_id,title,type,options,correct_answer,answer_explanation,points,position,required,meta)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10::jsonb) RETURNING *`,
    qid, title, type, JSON.stringify(options), validateText(input.correctAnswer, "Correct answer", 2000, false),
    validateText(input.answerExplanation, "Explanation", 5000, false), points, position, input.required === false ? 0 : 1, JSON.stringify(meta),
  );
  return row;
}

export async function deleteQuestion(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_learning_questions WHERE id=$1", validateLearningId(id, "Question"));
  return result.changes > 0;
}

export async function saveAssignment(courseId: number, input: any, existingId?: number): Promise<any> {
  const cid = validateLearningId(courseId, "Course");
  const title = validateText(input.title, "Title", 240);
  const slug = input.slug ? validateSlug(input.slug) : `${slugify(title)}-${Date.now()}`;
  const sectionId = input.sectionId ? validateLearningId(input.sectionId, "Section") : null;
  const totalMark = validateNumber(input.totalMark, "Total mark", 1, 10000, 100);
  const passMark = validateNumber(input.passMark, "Pass mark", 0, totalMark, 70);
  const attachments = parseStringArray(input.attachments, "Attachments", 20);
  if (existingId) {
    await getDb().execute(
      `UPDATE ry_learning_assignments SET title=$1,slug=$2,description=$3,section_id=$4,position=$5,total_mark=$6,pass_mark=$7,
       max_attempts=$8,attachments=$9,drip_type=$10,drip_value=$11,status=$12,updated_at=$13 WHERE id=$14 AND course_id=$15`,
      title, slug, validateText(input.description, "Description", 20000, false), sectionId,
      validateNumber(input.position, "Position", 0, 100000, 0), totalMark, passMark,
      validateNumber(input.maxAttempts, "Maximum attempts", 0, 1000, 0), JSON.stringify(attachments),
      validateDripType(input.dripType), validateText(input.dripValue, "Drip value", 200, false),
      input.status === "draft" ? "draft" : "published", now(), validateLearningId(existingId, "Assignment"), cid,
    );
    return getDb().one("SELECT * FROM ry_learning_assignments WHERE id=$1", existingId);
  }
  const row = await getDb().one(
    `INSERT INTO ry_learning_assignments (course_id,section_id,title,slug,description,position,total_mark,pass_mark,max_attempts,attachments,drip_type,drip_value,status,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14) RETURNING *`,
    cid, sectionId, title, slug, validateText(input.description, "Description", 20000, false),
    validateNumber(input.position, "Position", 0, 100000, 0), totalMark, passMark,
    validateNumber(input.maxAttempts, "Maximum attempts", 0, 1000, 0), JSON.stringify(attachments),
    validateDripType(input.dripType), validateText(input.dripValue, "Drip value", 200, false),
    input.status === "draft" ? "draft" : "published", now(),
  );
  return row;
}

export async function deleteAssignment(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_learning_assignments WHERE id=$1", validateLearningId(id, "Assignment"));
  return result.changes > 0;
}
