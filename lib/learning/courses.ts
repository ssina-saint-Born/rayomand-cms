import { getDb, now, withTransaction } from "@/lib/db";
import { LearningValidationError, parseStringArray, validateLearningId, validateLevel, validateNumber, validateSlug, validateStatus, validateText, validateVisibility } from "./types";

export interface CourseInput {
  title: string;
  slug?: string;
  summary?: string;
  description?: string;
  status?: string;
  visibility?: string;
  level?: string;
  language?: string;
  categoryId?: number | null;
  instructorId?: number | null;
  price?: number;
  salePrice?: number;
  saleStartsAt?: string;
  saleEndsAt?: string;
  coverImage?: string;
  previewVideo?: string;
  durationMinutes?: number;
  maxStudents?: number;
  enrollmentOpensAt?: string;
  enrollmentClosesAt?: string;
  certificateEnabled?: boolean;
  passingGrade?: number;
  metaTitle?: string;
  metaDescription?: string;
  tags?: string[];
  instructors?: number[];
  categoryName?: string;
}

function slugify(value: string): string {
  return value.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 180) || "course";
}

export async function listCourses(options: {
  status?: string;
  categoryId?: number;
  instructorId?: number;
  search?: string;
  limit?: number;
  offset?: number;
  order?: string;
} = {}): Promise<{ items: any[]; total: number }> {
  const clauses: string[] = [];
  const values: unknown[] = [];
  if (options.status) { values.push(options.status); clauses.push(`c.status=$${values.length}`); }
  if (options.categoryId) { values.push(options.categoryId); clauses.push(`c.category_id=$${values.length}`); }
  if (options.instructorId) { values.push(options.instructorId); clauses.push(`(c.instructor_id=$${values.length} OR EXISTS (SELECT 1 FROM ry_learning_course_instructors ci WHERE ci.course_id=c.id AND ci.user_id=$${values.length}))`); }
  if (options.search) { values.push(`%${options.search}%`); clauses.push(`(c.title ILIKE $${values.length} OR c.summary ILIKE $${values.length} OR c.description ILIKE $${values.length})`); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const totalRow = await getDb().one(`SELECT COUNT(*)::int AS total FROM ry_learning_courses c ${where}`, ...values);
  const order = options.order === "price" ? "c.price ASC" : options.order === "oldest" ? "c.id ASC" : "c.id DESC";
  const limit = Math.min(Math.max(options.limit || 20, 1), 100);
  const offset = Math.max(options.offset || 0, 0);
  const items = await getDb().many(
    `SELECT c.*, cat.name AS category_name,
      (SELECT COUNT(*)::int FROM ry_learning_lessons l WHERE l.course_id=c.id) AS lesson_count,
      (SELECT COUNT(*)::int FROM ry_learning_quizzes q WHERE q.course_id=c.id) AS quiz_count,
      (SELECT COUNT(*)::int FROM ry_learning_assignments a WHERE a.course_id=c.id) AS assignment_count,
      (SELECT COUNT(*)::int FROM ry_learning_enrollments e WHERE e.course_id=c.id AND e.status IN ('active','completed')) AS enrollment_count
     FROM ry_learning_courses c LEFT JOIN ry_learning_categories cat ON cat.id=c.category_id
     ${where} ORDER BY ${order} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    ...values,
    limit,
    offset,
  );
  for (const course of items) {
    const tags = await getDb().many("SELECT tag FROM ry_learning_course_tags WHERE course_id=$1 ORDER BY tag", course.id);
    course.tags = tags.map((row: any) => row.tag);
    const instructors = await getDb().many(
      "SELECT ci.user_id,ci.role,ci.commission,u.username,u.display_name FROM ry_learning_course_instructors ci JOIN users u ON u.id=ci.user_id WHERE ci.course_id=$1",
      course.id,
    );
    course.instructors = instructors;
  }
  return { items, total: Number(totalRow?.total || 0) };
}

export async function getCourse(idOrSlug: number | string): Promise<any | null> {
  const column = typeof idOrSlug === "number" || /^\d+$/.test(String(idOrSlug)) ? "id" : "slug";
  const course = await getDb().one(`SELECT * FROM ry_learning_courses WHERE ${column}=$1`, idOrSlug);
  if (!course) return null;
  const tags = await getDb().many("SELECT tag FROM ry_learning_course_tags WHERE course_id=$1 ORDER BY tag", course.id);
  const instructors = await getDb().many(
    "SELECT ci.user_id,ci.role,ci.commission,u.username,u.display_name FROM ry_learning_course_instructors ci JOIN users u ON u.id=ci.user_id WHERE ci.course_id=$1",
    course.id,
  );
  const reviews = await getDb().one("SELECT COALESCE(AVG(rating),0)::numeric(18,2) AS average, COUNT(*)::int AS total FROM ry_learning_reviews WHERE course_id=$1 AND status='approved'", course.id);
  return { ...course, tags: tags.map((row: any) => row.tag), instructors, rating: Number(reviews?.average || 0), reviewCount: Number(reviews?.total || 0) };
}

export async function saveCourse(input: CourseInput, existingId?: number): Promise<any> {
  const title = validateText(input.title, "Title", 240);
  const slug = input.slug ? validateSlug(input.slug) : slugify(title);
  const duplicate = await getDb().one("SELECT id FROM ry_learning_courses WHERE slug=$1 AND id IS DISTINCT FROM $2", slug, existingId || 0);
  if (duplicate) throw new LearningValidationError("A course with this slug already exists.");
  const status = validateStatus(input.status);
  const visibility = validateVisibility(input.visibility);
  const level = validateLevel(input.level);
  const price = validateNumber(input.price, "Price", 0, 1_000_000, 0);
  const salePrice = validateNumber(input.salePrice, "Sale price", 0, 1_000_000, 0);
  const durationMinutes = validateNumber(input.durationMinutes, "Duration", 0, 1_000_000, 0);
  const maxStudents = validateNumber(input.maxStudents, "Maximum students", 0, 1_000_000, 0);
  const passingGrade = validateNumber(input.passingGrade, "Passing grade", 0, 100, 70);
  const tags = parseStringArray(input.tags, "Tags", 30);
  let categoryId = input.categoryId ?? null;
  if (input.categoryName) {
    const name = validateText(input.categoryName, "Category", 120);
    const catSlug = slugify(name);
    const row = await getDb().one(
      `INSERT INTO ry_learning_categories (name,slug,description,created_at) VALUES ($1,$2,'',$3)
       ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
      name,
      catSlug,
      now(),
    );
    categoryId = Number(row.id);
  }
  const instructorId = input.instructorId ? validateLearningId(input.instructorId, "Instructor") : null;
  const instructors = Array.isArray(input.instructors) ? input.instructors.map((id) => validateLearningId(id, "Instructor")) : [];
  return withTransaction(async () => {
    let id = existingId || 0;
    if (existingId) {
      await getDb().execute(
        `UPDATE ry_learning_courses SET title=$1,slug=$2,summary=$3,description=$4,status=$5,visibility=$6,level=$7,
         language=$8,category_id=$9,instructor_id=$10,price=$11,sale_price=$12,sale_starts_at=$13,sale_ends_at=$14,
         cover_image=$15,preview_video=$16,duration_minutes=$17,max_students=$18,enrollment_opens_at=$19,
         enrollment_closes_at=$20,certificate_enabled=$21,passing_grade=$22,meta_title=$23,meta_description=$24,
         updated_at=$25 WHERE id=$26`,
        title, slug, validateText(input.summary, "Summary", 500, false), validateText(input.description, "Description", 20000, false),
        status, visibility, level, validateText(input.language, "Language", 20, false) || "fa", categoryId, instructorId,
        price, salePrice, validateText(input.saleStartsAt, "Sale start", 40, false), validateText(input.saleEndsAt, "Sale end", 40, false),
        validateText(input.coverImage, "Cover image", 1000, false), validateText(input.previewVideo, "Preview video", 1000, false),
        durationMinutes, maxStudents, validateText(input.enrollmentOpensAt, "Enrollment start", 40, false),
        validateText(input.enrollmentClosesAt, "Enrollment end", 40, false), input.certificateEnabled === false ? 0 : 1,
        passingGrade, validateText(input.metaTitle, "Meta title", 240, false), validateText(input.metaDescription, "Meta description", 500, false),
        now(), existingId,
      );
    } else {
      const row = await getDb().one(
        `INSERT INTO ry_learning_courses (title,slug,summary,description,status,visibility,level,language,category_id,instructor_id,
         price,sale_price,sale_starts_at,sale_ends_at,cover_image,preview_video,duration_minutes,max_students,enrollment_opens_at,
         enrollment_closes_at,certificate_enabled,passing_grade,meta_title,meta_description,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$25) RETURNING id`,
        title, slug, validateText(input.summary, "Summary", 500, false), validateText(input.description, "Description", 20000, false),
        status, visibility, level, validateText(input.language, "Language", 20, false) || "fa", categoryId, instructorId,
        price, salePrice, validateText(input.saleStartsAt, "Sale start", 40, false), validateText(input.saleEndsAt, "Sale end", 40, false),
        validateText(input.coverImage, "Cover image", 1000, false), validateText(input.previewVideo, "Preview video", 1000, false),
        durationMinutes, maxStudents, validateText(input.enrollmentOpensAt, "Enrollment start", 40, false),
        validateText(input.enrollmentClosesAt, "Enrollment end", 40, false), input.certificateEnabled === false ? 0 : 1,
        passingGrade, validateText(input.metaTitle, "Meta title", 240, false), validateText(input.metaDescription, "Meta description", 500, false),
        now(),
      );
      id = Number(row.id);
    }
    await getDb().execute("DELETE FROM ry_learning_course_tags WHERE course_id=$1", id);
    for (const tag of tags) await getDb().execute("INSERT INTO ry_learning_course_tags (course_id,tag) VALUES ($1,$2)", id, tag);
    await getDb().execute("DELETE FROM ry_learning_course_instructors WHERE course_id=$1", id);
    for (const userId of instructors) {
      await getDb().execute(
        "INSERT INTO ry_learning_course_instructors (course_id,user_id,role,commission,created_at) VALUES ($1,$2,'instructor',0,$3) ON CONFLICT DO NOTHING",
        id, userId, now(),
      );
    }
    return getCourse(id);
  });
}

export async function deleteCourse(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_learning_courses WHERE id=$1", validateLearningId(id, "Course"));
  return result.changes > 0;
}

export async function duplicateCourse(id: number): Promise<any> {
  const course = await getCourse(validateLearningId(id, "Course"));
  if (!course) throw new LearningValidationError("Course not found.");
  const copy = await saveCourse({
    title: `${course.title} (copy)`,
    slug: `${course.slug}-copy-${Date.now()}`,
    summary: course.summary, description: course.description, status: "draft", visibility: course.visibility,
    level: course.level, language: course.language, categoryId: course.category_id, instructorId: course.instructor_id,
    price: course.price, salePrice: course.sale_price, coverImage: course.cover_image, previewVideo: course.preview_video,
    durationMinutes: course.duration_minutes, maxStudents: course.max_students, certificateEnabled: !!course.certificate_enabled,
    passingGrade: course.passing_grade, metaTitle: course.meta_title, metaDescription: course.meta_description,
    tags: course.tags, instructors: (course.instructors || []).map((item: any) => Number(item.user_id)),
  });
  const sections = await getDb().many("SELECT * FROM ry_learning_sections WHERE course_id=$1 ORDER BY position,id", course.id);
  const sectionMap = new Map<number, number>();
  for (const section of sections) {
    const row = await getDb().one(
      "INSERT INTO ry_learning_sections (course_id,title,summary,position,created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      copy.id, section.title, section.summary, section.position, now(),
    );
    sectionMap.set(Number(section.id), Number(row.id));
  }
  for (const lesson of await getDb().many("SELECT * FROM ry_learning_lessons WHERE course_id=$1 ORDER BY position,id", course.id)) {
    await getDb().execute(
      `INSERT INTO ry_learning_lessons (course_id,section_id,title,slug,content,video_url,video_provider,attachments,type,duration_minutes,position,is_preview,is_free,drip_type,drip_value,status,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17)`,
      copy.id, sectionMap.get(Number(lesson.section_id)) || null, lesson.title, `${lesson.slug}-${Date.now()}`, lesson.content,
      lesson.video_url, lesson.video_provider, lesson.attachments, lesson.type, lesson.duration_minutes, lesson.position,
      lesson.is_preview, lesson.is_free, lesson.drip_type, lesson.drip_value, lesson.status, now(),
    );
  }
  return copy;
}
