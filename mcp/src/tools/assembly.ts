import { z } from "zod";
import type { ToolRegistry } from "../toolkit.js";
import { confirm, dryRun, idField, queryField, searchField } from "./common.js";

const forumCreate = {
    title: z.string().min(1),
    description: z.string().optional(),
    status: z.string().optional(),
    parent_id: idField.optional(),
};

export function registerAssemblyTools(registry: ToolRegistry): void {
    registry.register({
        name: "assembly.forums.list", title: "List forums",
        description: "List community forums.",
        scope: "assembly:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/assembly", query: { view: "forums" } }),
    });

    registry.register({
        name: "assembly.forums.create", title: "Create forum",
        description: "Create a community forum.",
        scope: "assembly:write",
        inputSchema: { ...forumCreate, dry_run: dryRun },
        plan: (args) => ({
            method: "POST", path: "/api/assembly",
            body: { action: "create-forum", title: args.title, description: args.description, status: args.status, parentId: args.parent_id },
        }),
        present: (data: any) => ({ id: data?.id ?? null, slug: data?.slug ?? null, title: data?.title ?? null }),
    });

    registry.register({
        name: "assembly.forums.delete", title: "Delete forum",
        description: "Delete a forum and its topics. Requires confirm=true.",
        scope: "assembly:write", destructive: true,
        inputSchema: { id: idField, confirm, dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/assembly", body: { action: "delete-forum", id: args.id } }),
    });

    registry.register({
        name: "assembly.topics.list", title: "List topics",
        description: "List topics, optionally filtered by forum or tag.",
        scope: "assembly:read",
        inputSchema: { forum_id: idField.optional(), tag: z.string().optional(), q: searchField, limit: z.number().int().min(1).max(200).optional(), query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/assembly/topics", query: { forumId: args.forum_id, tag: args.tag, q: args.q, limit: args.limit, ...args.query } }),
        present: (data: any) => ({ items: data?.items ?? [], total: data?.total ?? 0 }),
    });

    registry.register({
        name: "assembly.topics.get", title: "Read a discussion",
        description: "Read a topic with its replies.",
        scope: "assembly:read",
        inputSchema: { topic_id: idField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/assembly/topics", query: { topicId: args.topic_id, ...args.query } }),
    });

    registry.register({
        name: "assembly.topics.create", title: "Start a discussion",
        description: "Create a topic in a forum.",
        scope: "assembly:write",
        inputSchema: {
            forum_id: idField, title: z.string().min(1), body: z.string().min(1),
            topic_type: z.enum(["normal", "question"]).optional(),
            tags: z.array(z.string()).optional(), dry_run: dryRun,
        },
        plan: (args) => ({
            method: "POST", path: "/api/assembly/topics",
            body: { action: "create-topic", forumId: args.forum_id, title: args.title, body: args.body, topicType: args.topic_type, tags: args.tags },
        }),
        present: (data: any) => ({ id: data?.id ?? null, slug: data?.slug ?? null, title: data?.title ?? null }),
    });

    registry.register({
        name: "assembly.topics.reply", title: "Reply to a discussion",
        description: "Post a reply inside a topic.",
        scope: "assembly:write",
        inputSchema: { topic_id: idField, body: z.string().min(1), parent_id: idField.optional(), dry_run: dryRun },
        plan: (args) => ({
            method: "POST", path: "/api/assembly/topics",
            body: { action: "reply", topicId: args.topic_id, body: args.body, parentId: args.parent_id },
        }),
        present: (data: any) => ({ id: data?.id ?? null, topic_id: data?.topic_id ?? null }),
    });

    registry.register({
        name: "assembly.topics.delete", title: "Delete discussion",
        description: "Delete a topic and its replies. Requires confirm=true.",
        scope: "assembly:write", destructive: true,
        inputSchema: { id: idField, confirm, dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/assembly/topics", body: { action: "delete-topic", id: args.id } }),
    });

    registry.register({
        name: "assembly.members.list", title: "List members",
        description: "List community members.",
        scope: "assembly:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/assembly/members" }),
    });

    registry.register({
        name: "assembly.moderation.queue", title: "Moderation queue",
        description: "Read posts awaiting moderation.",
        scope: "assembly:write",
        inputSchema: { limit: z.number().int().min(1).max(200).optional(), query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/assembly", query: { view: "moderation", limit: args.limit, ...args.query } }),
    });
}