import { notFound } from "next/navigation";
import { getCourse } from "@/lib/learning/courses";
import { listCurriculum } from "@/lib/learning/curriculum";
import { learningViewer } from "@/lib/learning/access";
import { canViewCourse } from "@/lib/learning/access";
import { currentUser } from "@/lib/auth";
import CourseLearningClient from "@/components/learning/CourseLearningClient";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function CoursePage({ params }: { params: { slug: string } }) {
  const course = await getCourse(params.slug);
  if (!course || course.status !== "published") notFound();
  const viewer = learningViewer(await currentUser());
  if (!(await canViewCourse(viewer, course))) notFound();
  const curriculum = await listCurriculum(Number(course.id));
  const user = viewer.user;
  const enrollment = user
    ? await getDb().one("SELECT * FROM ry_learning_enrollments WHERE user_id=$1 AND course_id=$2", user.id, course.id)
    : null;
  const completedItems = enrollment
    ? await getDb().many("SELECT item_type,item_id FROM ry_learning_progress WHERE enrollment_id=$1 AND status IN ('completed','passed','graded')", enrollment.id)
    : [];
  const completedKeys = new Set(completedItems.map((item: any) => `${item.item_type}:${item.item_id}`));
  const prerequisites = await getDb().many("SELECT * FROM ry_learning_item_prerequisites");
  const allItems = [
    ...(curriculum.sections || []).flatMap((section: any) => section.items || []),
    ...(curriculum.unsectioned || []),
  ];
  const { isDripUnlocked } = await import("@/lib/learning/addons");
  for (const item of allItems) {
    const required = prerequisites.filter((rule: any) => rule.item_type === item.itemType && Number(rule.item_id) === Number(item.id));
    const preDone = required.length === 0 || required.every((rule: any) => completedKeys.has(`${rule.requires_type}:${rule.requires_id}`));
    const drip = isDripUnlocked(item, enrollment?.created_at || "", course.created_at, preDone);
    item.dripUnlocked = drip.unlocked;
    item.availableAt = drip.availableAt;
  }
  return <CourseLearningClient course={course} curriculum={curriculum} canManage={viewer.admin || viewer.instructor} />;
}
