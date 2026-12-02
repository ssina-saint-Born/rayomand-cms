import { ok, fail, readBody } from "@/lib/api";
import { learningActor, learningFailure, requireLearningUser } from "@/lib/learning/api-guard";
import { getLearningSettings, saveLearningSettings } from "@/lib/learning/settings";
import { deleteBundle, deletePlan, enrollInBundle, learningAnalytics, listBundles, listCollections, listGradebook, listPlans, listReviews, listSubscriptions, saveBundle, saveCollection, saveContentItem, savePlan, saveReview, subscribeUser, cancelSubscription, toggleWishlist, askCourseQuestion, listCourseQuestions, copyContentItemToLesson } from "@/lib/learning/addons";
import { getDb, now } from "@/lib/db";
import { validateLearningId } from "@/lib/learning/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "settings";
  const { viewer, user } = await learningActor();
  try {
    if (action === "settings") return ok(await getLearningSettings());
    if (action === "bundles") return ok(await listBundles());
    if (action === "bundle") {
      const { getBundle } = await import("@/lib/learning/addons");
      return ok(await getBundle(url.searchParams.get("id") || ""));
    }
    if (action === "plans") return ok(await listPlans());
    if (action === "subscriptions") return ok(await listSubscriptions(user && (viewer.admin || viewer.instructor) ? Number(url.searchParams.get("userId")) || undefined : user?.id));
    if (action === "collections") return ok(await listCollections());
    if (action === "content-items") return ok(await getDb().many("SELECT * FROM ry_learning_content_items WHERE collection_id=$1 ORDER BY id", Number(url.searchParams.get("collectionId")) || 0));
    if (action === "reviews") return ok(await listReviews(Number(url.searchParams.get("courseId"))));
    if (action === "analytics") {
      if (!viewer.admin && !viewer.instructor) return fail("Forbidden", 403);
      return ok(await learningAnalytics());
    }
    if (action === "gradebook") {
      if (!viewer.admin && !viewer.instructor) return fail("Forbidden", 403);
      return ok(await listGradebook(Number(url.searchParams.get("courseId")) || undefined));
    }
    if (action === "grade-scales") return ok(await getDb().many("SELECT * FROM ry_learning_grade_scales ORDER BY position"));
    if (action === "email-templates") {
      if (!viewer.admin) return fail("Forbidden", 403);
      return ok(await getDb().many("SELECT * FROM ry_learning_email_templates ORDER BY trigger_name"));
    }
    if (action === "email-queue") {
      if (!viewer.admin) return fail("Forbidden", 403);
      return ok(await getDb().many("SELECT * FROM ry_learning_email_queue ORDER BY id DESC LIMIT 200"));
    }
    if (action === "prerequisites") {
      const itemType = String(url.searchParams.get("itemType") || "");
      const itemId = Number(url.searchParams.get("itemId"));
      const where = itemType && itemId ? "WHERE item_type=$1 AND item_id=$2" : "";
      const values = itemType && itemId ? [itemType, itemId] : [];
      return ok(await getDb().many(`SELECT * FROM ry_learning_item_prerequisites ${where} ORDER BY id`, ...values));
    }
    if (action === "questions") return ok(await listCourseQuestions(Number(url.searchParams.get("courseId"))));
    if (action === "notification-preferences") {
      const gate = await requireLearningUser();
      if (gate.res) return gate.res;
      return ok(await getDb().many("SELECT * FROM ry_learning_notification_preferences WHERE user_id=$1", Number(gate.user.id)));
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
    if (action === "save-settings") {
      const { viewer } = await learningActor();
      if (!viewer.admin) return fail("Forbidden", 403);
      return ok(await saveLearningSettings(body.settings || body));
    }
    const gate = await requireLearningUser();
    if (gate.res) return gate.res;
    const userId = Number(gate.user.id);
    if (action === "save-bundle" || action === "delete-bundle") {
      if (!gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      if (action === "delete-bundle") return ok({ deleted: await deleteBundle(Number(body.id)) });
      return ok(await saveBundle(body, body.id ? Number(body.id) : undefined));
    }
    if (action === "enroll-bundle") return ok(await enrollInBundle(Number(body.bundleId), userId), 201);
    if (action === "save-plan" || action === "delete-plan") {
      if (!gate.viewer.admin) return fail("Forbidden", 403);
      if (action === "delete-plan") return ok({ deleted: await deletePlan(Number(body.id)) });
      return ok(await savePlan(body, body.id ? Number(body.id) : undefined));
    }
    if (action === "subscribe") return ok(await subscribeUser(Number(body.planId), userId), 201);
    if (action === "cancel-subscription") {
      const row = await getDb().one("SELECT * FROM ry_learning_subscriptions WHERE id=$1", Number(body.id));
      if (!row || (Number(row.user_id) !== userId && !gate.viewer.admin)) return fail("Forbidden", 403);
      return ok({ cancelled: await cancelSubscription(Number(body.id)) });
    }
    if (action === "save-collection") {
      if (!gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      return ok(await saveCollection(body, body.id ? Number(body.id) : undefined));
    }
    if (action === "save-content-item") {
      if (!gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      return ok(await saveContentItem(body, body.id ? Number(body.id) : undefined));
    }
    if (action === "copy-content") {
      if (!gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      return ok(await copyContentItemToLesson(Number(body.itemId), Number(body.lessonId)));
    }
    if (action === "save-review") return ok(await saveReview(Number(body.courseId), userId, body), 201);
    if (action === "toggle-wishlist") return ok(await toggleWishlist(Number(body.courseId), userId));
    if (action === "ask-question") return ok(await askCourseQuestion(Number(body.courseId), userId, body), 201);
    if (action === "save-prerequisite") {
      if (!gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      await getDb().execute(
        `INSERT INTO ry_learning_item_prerequisites (item_type,item_id,requires_type,requires_id,created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        String(body.itemType || "").slice(0, 40), validateLearningId(body.itemId, "Item"),
        String(body.requiresType || "").slice(0, 40), validateLearningId(body.requiresId, "Prerequisite"), now(),
      );
      return ok({ saved: true }, 201);
    }
    if (action === "delete-prerequisite") {
      if (!gate.viewer.admin && !gate.viewer.instructor) return fail("Forbidden", 403);
      await getDb().execute("DELETE FROM ry_learning_item_prerequisites WHERE id=$1", validateLearningId(body.id, "Prerequisite"));
      return ok({ deleted: true });
    }
    if (action === "save-grade-scale") {
      if (!gate.viewer.admin) return fail("Forbidden", 403);
      const row = await getDb().one(
        `INSERT INTO ry_learning_grade_scales (grade_name,grade_point,percent_from,percent_to,position) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        String(body.gradeName || "").slice(0, 20), Number(body.gradePoint) || 0, Number(body.percentFrom) || 0, Number(body.percentTo) || 0, Number(body.position) || 0,
      );
      return ok(row, 201);
    }
    if (action === "save-email-template") {
      if (!gate.viewer.admin) return fail("Forbidden", 403);
      await getDb().execute(
        `INSERT INTO ry_learning_email_templates (trigger_name,subject,body,enabled,updated_at) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (trigger_name) DO UPDATE SET subject=EXCLUDED.subject,body=EXCLUDED.body,enabled=EXCLUDED.enabled,updated_at=EXCLUDED.updated_at`,
        String(body.triggerName || ""), String(body.subject || ""), String(body.body || ""), body.enabled === false ? 0 : 1, new Date().toISOString(),
      );
      return ok({ saved: true });
    }
    if (action === "save-notification-preference") {
      await getDb().execute(
        `INSERT INTO ry_learning_notification_preferences (user_id,channel,trigger_name,opt_in) VALUES ($1,$2,$3,$4)
         ON CONFLICT (user_id,channel,trigger_name) DO UPDATE SET opt_in=EXCLUDED.opt_in`,
        userId, String(body.channel || "onsite"), String(body.triggerName || ""), body.optIn === false ? 0 : 1,
      );
      return ok({ saved: true });
    }
    if (action === "mark-notifications-read") {
      await getDb().execute("UPDATE ry_learning_notifications SET status='read' WHERE user_id=$1", userId);
      return ok({ read: true });
    }
    return fail("Unknown action", 400);
  } catch (error) {
    return learningFailure(error);
  }
}
