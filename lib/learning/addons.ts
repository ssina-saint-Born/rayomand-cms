import { getDb, now, withTransaction } from "@/lib/db";
import { getCourse } from "./courses";
import { enrollUser } from "./progress";
import { LearningValidationError, parseStringArray, validateLearningId, validateNumber, validateSlug, validateText } from "./types";

export async function listBundles(): Promise<any[]> {
  const items = await getDb().many("SELECT * FROM ry_learning_bundles ORDER BY id DESC");
  return items.map((bundle) => ({
    ...bundle,
    course_ids: typeof bundle.course_ids === "string" ? JSON.parse(bundle.course_ids || "[]") : bundle.course_ids,
  }));
}

export async function getBundle(idOrSlug: number | string): Promise<any | null> {
  const column = typeof idOrSlug === "number" || /^\d+$/.test(String(idOrSlug)) ? "id" : "slug";
  const bundle = await getDb().one(`SELECT * FROM ry_learning_bundles WHERE ${column}=$1`, idOrSlug);
  if (!bundle) return null;
  const ids = typeof bundle.course_ids === "string" ? JSON.parse(bundle.course_ids || "[]") : bundle.course_ids;
  const courseIds = Array.isArray(ids) ? ids.map((id: any) => Number(id)) : [];
  const courses = courseIds.length
    ? await getDb().many("SELECT id,title,slug,cover_image,price,sale_price,level,duration_minutes FROM ry_learning_courses WHERE id = ANY($1::int[])", courseIds)
    : [];
  const total = courses.reduce((sum: number, course: any) => sum + Number(course.price || 0), 0);
  return { ...bundle, course_ids: courseIds, courses, regular_total: total };
}

export async function saveBundle(input: any, existingId?: number): Promise<any> {
  const title = validateText(input.title, "Title", 240);
  const slug = input.slug ? validateSlug(input.slug) : title.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 180);
  const courseIds = Array.isArray(input.courseIds) ? input.courseIds.map((id: any) => validateLearningId(id, "Course")) : [];
  const price = validateNumber(input.price, "Price", 0, 1_000_000, 0);
  const salePrice = validateNumber(input.salePrice, "Sale price", 0, 1_000_000, 0);
  const values = [title, slug, validateText(input.description, "Description", 20000, false), price, salePrice,
    input.status === "published" ? "published" : "draft", JSON.stringify(courseIds), input.certificateEnabled ? 1 : 0, now()];
  if (existingId) {
    await getDb().execute(
      `UPDATE ry_learning_bundles SET title=$1,slug=$2,description=$3,price=$4,sale_price=$5,status=$6,course_ids=$7,certificate_enabled=$8,updated_at=$9 WHERE id=$10`,
      ...values, validateLearningId(existingId, "Bundle"),
    );
    return getBundle(existingId);
  }
  const row = await getDb().one(
    `INSERT INTO ry_learning_bundles (title,slug,description,price,sale_price,status,course_ids,certificate_enabled,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
    ...values,
  );
  return getBundle(Number(row.id));
}

export async function deleteBundle(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_learning_bundles WHERE id=$1", validateLearningId(id, "Bundle"));
  return result.changes > 0;
}

export async function enrollInBundle(bundleId: number, userId: number): Promise<{ enrolled: number[] }> {
  const bundle = await getBundle(validateLearningId(bundleId, "Bundle"));
  if (!bundle) throw new LearningValidationError("Bundle not found.");
  const enrolled: number[] = [];
  await withTransaction(async () => {
    for (const courseId of bundle.course_ids) {
      const course = await getCourse(Number(courseId));
      if (!course || course.status !== "published") continue;
      await enrollUser(Number(courseId), userId, { source: "bundle", bundleId: Number(bundleId) });
      enrolled.push(Number(courseId));
    }
  });
  return { enrolled };
}

export async function listPlans(): Promise<any[]> {
  const plans = await getDb().many("SELECT * FROM ry_learning_subscription_plans ORDER BY position,id");
  for (const plan of plans) {
    plan.items = await getDb().many("SELECT * FROM ry_learning_subscription_plan_items WHERE plan_id=$1", plan.id);
  }
  return plans;
}

export async function savePlan(input: any, existingId?: number): Promise<any> {
  const title = validateText(input.title, "Title", 240);
  const slug = input.slug ? validateSlug(input.slug) : title.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 180);
  const items: Array<{ objectType: string; objectId: number }> = Array.isArray(input.items)
    ? input.items.map((item: any) => ({ objectType: validateText(item.objectType, "Object type", 40), objectId: validateLearningId(item.objectId, "Object") }))
    : [];
  const values = [
    title, slug, validateText(input.description, "Description", 20000, false),
    validateText(input.paymentType, "Payment type", 40, false) || "recurring",
    validateText(input.planType, "Plan type", 40, false) || "paid",
    validateText(input.recurringInterval, "Interval", 40, false) || "month",
    validateNumber(input.recurringLimit, "Recurring limit", 0, 1000, 0),
    validateNumber(input.regularPrice, "Price", 0, 1_000_000, 0),
    validateNumber(input.salePrice, "Sale price", 0, 1_000_000, 0),
    validateText(input.saleStartsAt, "Sale start", 40, false), validateText(input.saleEndsAt, "Sale end", 40, false),
    validateNumber(input.enrollmentFee, "Enrollment fee", 0, 1_000_000, 0),
    validateNumber(input.trialDuration, "Trial duration", 0, 3650, 0),
    validateText(input.trialUnit, "Trial unit", 20, false) || "day",
    input.provideCertificate ? 1 : 0, validateText(input.taxCollection, "Tax collection", 20, false) || "no",
    input.status === "inactive" ? "inactive" : "active", validateNumber(input.position, "Position", 0, 100000, 0), now(),
  ];
  return withTransaction(async () => {
    let id = existingId || 0;
    if (existingId) {
      await getDb().execute(
        `UPDATE ry_learning_subscription_plans SET title=$1,slug=$2,description=$3,payment_type=$4,plan_type=$5,recurring_interval=$6,
         recurring_limit=$7,regular_price=$8,sale_price=$9,sale_starts_at=$10,sale_ends_at=$11,enrollment_fee=$12,trial_duration=$13,
         trial_unit=$14,provide_certificate=$15,tax_collection=$16,status=$17,position=$18,updated_at=$19 WHERE id=$20`,
        ...values, validateLearningId(existingId, "Plan"),
      );
      id = existingId;
    } else {
      const row = await getDb().one(
        `INSERT INTO ry_learning_subscription_plans (title,slug,description,payment_type,plan_type,recurring_interval,recurring_limit,regular_price,sale_price,sale_starts_at,sale_ends_at,enrollment_fee,trial_duration,trial_unit,provide_certificate,tax_collection,status,position,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$19) RETURNING id`,
        ...values,
      );
      id = Number(row.id);
    }
    await getDb().execute("DELETE FROM ry_learning_subscription_plan_items WHERE plan_id=$1", id);
    for (const item of items) {
      await getDb().execute(
        "INSERT INTO ry_learning_subscription_plan_items (plan_id,object_type,object_id,created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        id, item.objectType, item.objectId, now(),
      );
    }
    return getDb().one("SELECT * FROM ry_learning_subscription_plans WHERE id=$1", id);
  });
}

export async function deletePlan(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_learning_subscription_plans WHERE id=$1", validateLearningId(id, "Plan"));
  return result.changes > 0;
}

export async function subscribeUser(planId: number, userId: number): Promise<any> {
  const plan = await getDb().one("SELECT * FROM ry_learning_subscription_plans WHERE id=$1", validateLearningId(planId, "Plan"));
  if (!plan || plan.status !== "active") throw new LearningValidationError("Plan is not available.");
  const existing = await getDb().one("SELECT * FROM ry_learning_subscriptions WHERE user_id=$1 AND plan_id=$2", userId, planId);
  const trialEnds = Number(plan.trial_duration) > 0 ? new Date(Date.now() + Number(plan.trial_duration) * 86400000).toISOString() : "";
  const nextPayment = plan.payment_type === "recurring" ? new Date(Date.now() + 30 * 86400000).toISOString() : "";
  if (existing) {
    await getDb().execute("UPDATE ry_learning_subscriptions SET status='active',trial_ends_at=$1,next_payment_at=$2 WHERE id=$3", trialEnds, nextPayment, existing.id);
    return getDb().one("SELECT * FROM ry_learning_subscriptions WHERE id=$1", existing.id);
  }
  const row = await getDb().one(
    `INSERT INTO ry_learning_subscriptions (user_id,plan_id,status,auto_renew,started_at,trial_ends_at,next_payment_at,created_at)
     VALUES ($1,$2,'active',1,$3,$4,$5,$3) RETURNING *`,
    userId, planId, now(), trialEnds, nextPayment,
  );
  const items = await getDb().many("SELECT * FROM ry_learning_subscription_plan_items WHERE plan_id=$1 AND object_type='course'", planId);
  for (const item of items) await enrollUser(Number(item.object_id), userId, { source: "subscription" });
  return row;
}

export async function cancelSubscription(id: number): Promise<boolean> {
  const result = await getDb().execute("UPDATE ry_learning_subscriptions SET status='cancelled',auto_renew=0 WHERE id=$1", validateLearningId(id, "Subscription"));
  return result.changes > 0;
}

export async function listSubscriptions(userId?: number): Promise<any[]> {
  const where = userId ? "WHERE s.user_id=$1" : "";
  const values = userId ? [userId] : [];
  return getDb().many(
    `SELECT s.*,p.title AS plan_title,p.recurring_interval,p.regular_price,u.username,u.display_name
     FROM ry_learning_subscriptions s JOIN ry_learning_subscription_plans p ON p.id=s.plan_id JOIN users u ON u.id=s.user_id ${where} ORDER BY s.id DESC`,
    ...values,
  );
}

export function isDripUnlocked(item: { drip_type: string; drip_value: string }, enrolledAt: string, courseStartedAt: string, prerequisitesDone: boolean): { unlocked: boolean; availableAt: string } {
  const type = item.drip_type || "none";
  if (type === "none") return { unlocked: true, availableAt: "" };
  if (type === "unlock_by_date") {
    const at = item.drip_value || "";
    return { unlocked: !!at && new Date(at).getTime() <= Date.now(), availableAt: at };
  }
  if (type === "specific_days") {
    const days = Number(item.drip_value || 0);
    const base = enrolledAt || courseStartedAt;
    const at = base && days > 0 ? new Date(new Date(base).getTime() + days * 86400000).toISOString() : "";
    return { unlocked: !!at && new Date(at).getTime() <= Date.now(), availableAt: at };
  }
  if (type === "unlock_sequentially") {
    return { unlocked: false, availableAt: "" };
  }
  if (type === "after_prerequisite") {
    return { unlocked: prerequisitesDone, availableAt: "" };
  }
  return { unlocked: true, availableAt: "" };
}

export async function listCollections(): Promise<any[]> {
  return getDb().many("SELECT c.*, (SELECT COUNT(*)::int FROM ry_learning_content_items i WHERE i.collection_id=c.id) AS item_count FROM ry_learning_content_collections c ORDER BY c.id DESC");
}

export async function saveCollection(input: any, existingId?: number): Promise<any> {
  const title = validateText(input.title, "Title", 240);
  const slug = input.slug ? validateSlug(input.slug) : title.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 180);
  if (existingId) {
    await getDb().execute("UPDATE ry_learning_content_collections SET title=$1,slug=$2,description=$3 WHERE id=$4", title, slug, validateText(input.description, "Description", 5000, false), validateLearningId(existingId, "Collection"));
    return getDb().one("SELECT * FROM ry_learning_content_collections WHERE id=$1", existingId);
  }
  return getDb().one("INSERT INTO ry_learning_content_collections (title,slug,description,created_at) VALUES ($1,$2,$3,$4) RETURNING *", title, slug, validateText(input.description, "Description", 5000, false), now());
}

export async function saveContentItem(input: any, existingId?: number): Promise<any> {
  const itemType = validateText(input.itemType, "Item type", 40);
  const title = validateText(input.title, "Title", 240);
  const payload = input.payload && typeof input.payload === "object" ? input.payload : {};
  const collectionId = input.collectionId ? validateLearningId(input.collectionId, "Collection") : null;
  if (existingId) {
    await getDb().execute("UPDATE ry_learning_content_items SET collection_id=$1,item_type=$2,title=$3,payload=$4::jsonb,updated_at=$5 WHERE id=$6", collectionId, itemType, title, JSON.stringify(payload), now(), validateLearningId(existingId, "Content"));
    return getDb().one("SELECT * FROM ry_learning_content_items WHERE id=$1", existingId);
  }
  return getDb().one("INSERT INTO ry_learning_content_items (collection_id,item_type,title,payload,created_at,updated_at) VALUES ($1,$2,$3,$4::jsonb,$5,$5) RETURNING *", collectionId, itemType, title, JSON.stringify(payload), now());
}

export async function copyContentItemToLesson(itemId: number, lessonId: number): Promise<any> {
  const item = await getDb().one("SELECT * FROM ry_learning_content_items WHERE id=$1", validateLearningId(itemId, "Content"));
  const lesson = await getDb().one("SELECT * FROM ry_learning_lessons WHERE id=$1", validateLearningId(lessonId, "Lesson"));
  if (!item || !lesson) throw new LearningValidationError("Content or lesson not found.");
  const payload = typeof item.payload === "string" ? JSON.parse(item.payload || "{}") : item.payload || {};
  const extra = validateText(payload.content, "Content", 200000, false);
  await getDb().execute("UPDATE ry_learning_lessons SET content=$1,updated_at=$2 WHERE id=$3", `${lesson.content}\n\n${extra}`.trim(), now(), lessonId);
  return { copied: true };
}

export async function learningAnalytics(): Promise<any> {
  const [courses, enrollments, completed, revenue, attempts, certificates] = await Promise.all([
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_learning_courses"),
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_learning_enrollments"),
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_learning_enrollments WHERE status='completed'"),
    getDb().one("SELECT COALESCE(SUM(price),0)::numeric(18,2) AS total FROM ry_learning_courses WHERE status='published'"),
    getDb().one("SELECT COUNT(*)::int AS total, COALESCE(AVG(percentage),0)::numeric(18,2) AS avg FROM ry_learning_quiz_attempts"),
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_learning_certificates WHERE revoked=0"),
  ]);
  const topCourses = await getDb().many(
    `SELECT c.id,c.title,c.slug,COUNT(e.id)::int AS students,
       COALESCE(AVG(e.progress),0)::numeric(18,2) AS avg_progress
     FROM ry_learning_courses c LEFT JOIN ry_learning_enrollments e ON e.course_id=c.id
     GROUP BY c.id ORDER BY students DESC LIMIT 10`,
  );
  return {
    courses: Number(courses?.total || 0),
    enrollments: Number(enrollments?.total || 0),
    completed: Number(completed?.total || 0),
    completionRate: Number(enrollments?.total || 0) ? Math.round((Number(completed?.total || 0) / Number(enrollments.total)) * 100) : 0,
    catalogValue: Number(revenue?.total || 0),
    attempts: Number(attempts?.total || 0),
    averageScore: Number(attempts?.avg || 0),
    certificates: Number(certificates?.total || 0),
    topCourses,
  };
}

export async function listGradebook(courseId?: number): Promise<any[]> {
  const where = courseId ? "WHERE g.course_id=$1" : "";
  const values = courseId ? [courseId] : [];
  return getDb().many(
    `SELECT g.*,c.title AS course_title,u.username,u.display_name FROM ry_learning_gradebooks g
     JOIN ry_learning_courses c ON c.id=g.course_id JOIN users u ON u.id=g.user_id ${where} ORDER BY g.updated_at DESC`,
    ...values,
  );
}

export async function resolveGrade(percent: number): Promise<string> {
  const row = await getDb().one("SELECT grade_name FROM ry_learning_grade_scales WHERE $1 BETWEEN percent_from AND percent_to ORDER BY position LIMIT 1", percent);
  return row?.grade_name || "";
}

export async function listReviews(courseId: number): Promise<any[]> {
  return getDb().many(
    "SELECT r.*,u.username,u.display_name FROM ry_learning_reviews r JOIN users u ON u.id=r.user_id WHERE r.course_id=$1 AND r.status='approved' ORDER BY r.id DESC",
    validateLearningId(courseId, "Course"),
  );
}

export async function saveReview(courseId: number, userId: number, input: any): Promise<any> {
  const rating = validateNumber(input.rating, "Rating", 1, 5);
  const existing = await getDb().one("SELECT * FROM ry_learning_reviews WHERE course_id=$1 AND user_id=$2", courseId, userId);
  if (existing) {
    await getDb().execute("UPDATE ry_learning_reviews SET rating=$1,title=$2,content=$3,updated_at=$4 WHERE id=$5", rating, validateText(input.title, "Title", 240, false), validateText(input.content, "Content", 5000, false), now(), existing.id);
    return getDb().one("SELECT * FROM ry_learning_reviews WHERE id=$1", existing.id);
  }
  return getDb().one(
    "INSERT INTO ry_learning_reviews (course_id,user_id,rating,title,content,status,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,'approved',$6,$6) RETURNING *",
    validateLearningId(courseId, "Course"), validateLearningId(userId, "User"), rating, validateText(input.title, "Title", 240, false), validateText(input.content, "Content", 5000, false), now(),
  );
}

export async function toggleWishlist(courseId: number, userId: number): Promise<{ active: boolean }> {
  const existing = await getDb().one("SELECT 1 FROM ry_learning_wishlists WHERE user_id=$1 AND course_id=$2", userId, courseId);
  if (existing) {
    await getDb().execute("DELETE FROM ry_learning_wishlists WHERE user_id=$1 AND course_id=$2", userId, courseId);
    return { active: false };
  }
  await getDb().execute("INSERT INTO ry_learning_wishlists (user_id,course_id,created_at) VALUES ($1,$2,$3)", userId, courseId, now());
  return { active: true };
}

export async function listWishlist(userId: number): Promise<any[]> {
  return getDb().many(
    "SELECT c.* FROM ry_learning_wishlists w JOIN ry_learning_courses c ON c.id=w.course_id WHERE w.user_id=$1 ORDER BY w.created_at DESC",
    userId,
  );
}

export async function saveLessonNote(lessonId: number, userId: number, content: string): Promise<any> {
  return getDb().one(
    `INSERT INTO ry_learning_lesson_notes (user_id,lesson_id,content,created_at,updated_at) VALUES ($1,$2,$3,$4,$4)
     ON CONFLICT (user_id,lesson_id) DO UPDATE SET content=EXCLUDED.content,updated_at=EXCLUDED.updated_at RETURNING *`,
    userId, validateLearningId(lessonId, "Lesson"), validateText(content, "Note", 20000, false), now(),
  );
}

export async function listLessonNotes(userId: number, lessonId?: number): Promise<any[]> {
  const where = lessonId ? "AND n.lesson_id=$2" : "";
  const values = lessonId ? [userId, lessonId] : [userId];
  return getDb().many(
    `SELECT n.*,l.title AS lesson_title,l.course_id FROM ry_learning_lesson_notes n JOIN ry_learning_lessons l ON l.id=n.lesson_id WHERE n.user_id=$1 ${where} ORDER BY n.updated_at DESC`,
    ...values,
  );
}

export async function askCourseQuestion(courseId: number, userId: number, input: any): Promise<any> {
  return getDb().one(
    "INSERT INTO ry_learning_questions_threads (course_id,user_id,lesson_id,title,content,status,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,'open',$6,$6) RETURNING *",
    validateLearningId(courseId, "Course"), validateLearningId(userId, "User"),
    input.lessonId ? validateLearningId(input.lessonId, "Lesson") : null,
    validateText(input.title, "Title", 240), validateText(input.content, "Content", 20000, false), now(),
  );
}

export async function listCourseQuestions(courseId: number): Promise<any[]> {
  return getDb().many(
    "SELECT q.*,u.username,u.display_name FROM ry_learning_questions_threads q JOIN users u ON u.id=q.user_id WHERE q.course_id=$1 ORDER BY q.id DESC",
    validateLearningId(courseId, "Course"),
  );
}

export async function myLearningDashboard(userId: number): Promise<any> {
  const enrollments = await getDb().many(
    `SELECT e.*,c.title,c.slug,c.cover_image,c.level,c.duration_minutes,
      (SELECT COUNT(*)::int FROM ry_learning_lessons l WHERE l.course_id=c.id AND l.status='published') AS lesson_count
     FROM ry_learning_enrollments e JOIN ry_learning_courses c ON c.id=e.course_id WHERE e.user_id=$1 ORDER BY e.updated_at DESC`,
    userId,
  );
  const certificates = await getDb().many("SELECT * FROM ry_learning_certificates WHERE user_id=$1 AND revoked=0 ORDER BY id DESC", userId);
  const notifications = await getDb().many("SELECT * FROM ry_learning_notifications WHERE user_id=$1 ORDER BY id DESC LIMIT 20", userId);
  const wishlist = await listWishlist(userId);
  return { enrollments, certificates, notifications, wishlist };
}
