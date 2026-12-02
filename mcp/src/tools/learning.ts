import { z } from "zod";
import type { ToolRegistry } from "../toolkit.js";
import { confirm, dryRun, idField, queryField } from "./common.js";

const courseFields = {
    title: z.string().min(1),
    summary: z.string().optional(),
    description: z.string().optional(),
    status: z.enum(["draft", "pending", "published", "archived"]).optional(),
    visibility: z.string().optional(),
    level: z.string().optional(),
    price: z.number().optional(),
    slug: z.string().optional(),
};

export function registerLearningTools(registry: ToolRegistry): void {
    registry.register({
        name: "learning.courses.list", title: "List courses",
        description: "List courses. Public readers only see published courses.",
        scope: "learning:read",
        inputSchema: { status: z.string().optional(), q: z.string().optional(), limit: z.number().int().min(1).max(200).optional(), query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/learning/courses", query: { status: args.status, q: args.q, limit: args.limit, ...args.query } }),
        present: (data: any) => ({ items: data?.items ?? [], total: data?.total ?? 0 }),
    });

    registry.register({
        name: "learning.courses.get", title: "Get course",
        description: "Read one course with its curriculum.",
        scope: "learning:read",
        inputSchema: { id: idField.optional(), slug: z.string().optional(), query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/learning/courses", query: { id: args.id, slug: args.slug, ...args.query } }),
        present: (data: any) => ({ id: data?.course?.id ?? null, title: data?.course?.title ?? null, sections: data?.curriculum?.sections ?? [], course: data?.course ?? null }),
    });

    registry.register({
        name: "learning.courses.create", title: "Create course",
        description: "Create a course (draft by default).",
        scope: "learning:write",
        inputSchema: { ...courseFields, dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/learning/courses", body: { action: "save-course", ...args } }),
        present: (data: any) => ({ id: data?.id ?? null, slug: data?.slug ?? null, title: data?.title ?? null, status: data?.status ?? null }),
    });

    registry.register({
        name: "learning.courses.update", title: "Update course",
        description: "Update a course. Set status to published to publish it.",
        scope: "learning:write",
        inputSchema: { id: idField, ...courseFields, dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/learning/courses", body: { action: "save-course", ...args } }),
        present: (data: any) => ({ id: data?.id ?? null, slug: data?.slug ?? null, title: data?.title ?? null, status: data?.status ?? null }),
    });

    registry.register({
        name: "learning.courses.section.save", title: "Save a section",
        description: "Create or update a section inside a course.",
        scope: "learning:write",
        inputSchema: { course_id: idField, id: idField.optional(), title: z.string().min(1), dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/learning/courses", body: { action: "save-section", courseId: args.course_id, id: args.id, title: args.title } }),
        present: (data: any) => ({ id: data?.id ?? null, title: data?.title ?? null }),
    });

    registry.register({
        name: "learning.courses.lesson.save", title: "Save a lesson",
        description: "Create or update a lesson inside a section.",
        scope: "learning:write",
        inputSchema: {
            course_id: idField, section_id: idField.optional(), id: idField.optional(),
            title: z.string().min(1), content: z.string().optional(), dry_run: dryRun,
        },
        plan: (args) => ({
            method: "POST", path: "/api/learning/courses",
            body: { action: "save-lesson", courseId: args.course_id, sectionId: args.section_id, id: args.id, title: args.title, content: args.content },
        }),
        present: (data: any) => ({ id: data?.id ?? null, title: data?.title ?? null }),
    });

    registry.register({
        name: "learning.courses.delete", title: "Delete course",
        description: "Delete a course. Requires confirm=true.",
        scope: "learning:write", destructive: true,
        inputSchema: { id: idField, confirm, dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/learning/courses", body: { action: "delete-course", id: args.id } }),
    });

    registry.register({
        name: "learning.progress.list", title: "Learner progress",
        description: "Read learner progress entries.",
        scope: "learning:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/learning/progress" }),
    });
}