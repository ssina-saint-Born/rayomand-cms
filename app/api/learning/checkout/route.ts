import { ok, fail, readBody } from "@/lib/api";
import { learningActor, learningFailure, requireLearningUser } from "@/lib/learning/api-guard";
import { coursePrice, startCourseCheckout, verifyCourseCheckout } from "@/lib/learning/checkout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  try {
    return ok(await coursePrice(Number(url.searchParams.get("courseId"))));
  } catch (error) {
    return learningFailure(error);
  }
}

export async function POST(req: Request) {
  const body = await readBody(req);
  const action = String(body.action || "");
  try {
    if (action === "start") {
      const gate = await requireLearningUser();
      if (gate.res) return gate.res;
      const origin = new URL(req.url).origin;
      const callback = typeof body.callbackUrl === "string" && body.callbackUrl.startsWith("/")
        ? new URL(body.callbackUrl, origin).toString()
        : new URL("/learning/my", origin).toString();
      return ok(await startCourseCheckout(Number(body.courseId), Number(gate.user.id), callback));
    }
    if (action === "verify") {
      const gate = await learningActor();
      return ok(await verifyCourseCheckout(Number(body.orderId), String(body.authority || ""), gate.user?.id));
    }
    return fail("Unknown action", 400);
  } catch (error) {
    return learningFailure(error);
  }
}
