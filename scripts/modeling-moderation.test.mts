import assert from "node:assert/strict";
import test from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

test("working moderation snapshots expose the reviewed content and preserve safe fallbacks", async () => {
  const { moderationWorkingRevision } = await import("../lib/modeling/moderation");
  const content = [{ id: "working", type: "paragraph", attrs: { text: "Working body" } }];
  const snapshot = { title: "Working title", content, excerpt: "Working excerpt", slug: "working-title", seo: { seo_title: "Working SEO" } };
  const working = moderationWorkingRevision({
    id: 17,
    title: "Working title",
    content: JSON.stringify([{ id: "old", type: "paragraph", attrs: { text: "Column body" } }]),
    excerpt: "Working excerpt",
    snapshot: JSON.stringify(snapshot),
  });
  assert.deepEqual(working, { id: 17, title: "Working title", content, excerpt: "Working excerpt", snapshot });

  const legacyContent = [{ id: "legacy", type: "paragraph", attrs: { text: "Legacy body" } }];
  assert.deepEqual(moderationWorkingRevision({ id: 18, title: "Legacy", content: JSON.stringify(legacyContent), excerpt: "", snapshot: "{bad" }), {
    id: 18, title: "Legacy", content: legacyContent, excerpt: "", snapshot: {},
  });
  assert.equal(moderationWorkingRevision(null), null);
});

test("effective workflow states include working, published, draft, and product fallbacks", async () => {
  const { effectiveWorkflowState } = await import("../lib/modeling/workflows");
  const states = [
    { state: "draft", published: 0 },
    { state: "review", published: 0 },
    { state: "published", published: 1 },
  ];
  const base = { revisionable: true, states, initialState: "draft" };
  assert.equal(effectiveWorkflowState({ ...base, workingState: "review", liveStatus: "publish", latestRevisionState: "published" }), "review");
  assert.equal(effectiveWorkflowState({ ...base, liveStatus: "draft", latestRevisionState: "review" }), "draft");
  assert.equal(effectiveWorkflowState({ ...base, liveStatus: "publish" }), "published");
  assert.equal(effectiveWorkflowState({ ...base, liveStatus: "private", latestRevisionState: "review" }), "review");
  assert.equal(effectiveWorkflowState({ ...base, liveStatus: "publish", states: states.slice(0, 2) }), "draft");
  assert.equal(effectiveWorkflowState({ ...base, revisionable: false, rowState: "review", workingState: "published" }), "review");
  assert.equal(effectiveWorkflowState({ ...base, revisionable: false, rowState: null, workingState: "review" }), "draft");
});

test("moderated revisions preserve live content and enforce transition ownership", { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl;
  const { getDb, closeDb } = await import("../lib/db");
  const { createUser, getUser } = await import("../lib/users");
  const { createPost, getPost, deletePost } = await import("../lib/posts");
  const { createWorkflow, addState, addTransition, deleteWorkflow, deleteState, isWorkflowStateInUse } = await import("../lib/modeling/workflows");
  const { createContentType, deleteContentType } = await import("../lib/modeling/contentTypes");
  const { setEntityBundle } = await import("../lib/modeling/entityBundles");
  const { saveWorkingRevision, applyTransition, moderationView, pendingItems } = await import("../lib/modeling/moderation");
  const { setMetaBatch, getPostMeta } = await import("../lib/postmeta");

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const userIds: number[] = [];
  const postIds: number[] = [];
  let workflowId = 0;
  let contentTypeId = 0;
  let otherWorkflowId = 0;
  let wrongTransitionId = 0;
  let fallbackWorkflowId = 0;
  let fallbackContentTypeId = 0;

  async function user(role: string, name: string) {
    const id = await createUser({
      username: `${name}_${suffix}`,
      email: null,
      password_hash: null,
      display_name: name,
      role,
    });
    userIds.push(id);
    return (await getUser(id))!;
  }

  try {
    await getDb().one("SELECT 1");
    const workflow = await createWorkflow({ machine_name: `editorial_${suffix}`, label: "Editorial" });
    workflowId = workflow.id;
    await addState(workflowId, { state: "review", label: "Review", published: false, weight: 1 });
    const publishedState = await addState(workflowId, { state: "published", label: "Published", published: true, weight: 2 });
    const draftToReview = await addTransition(workflowId, { from_state: "draft", to_state: "review", min_role: "contributor", label: "Send to review" });
    const draftToPublished = await addTransition(workflowId, { from_state: "draft", to_state: "published", min_role: "author", label: "Publish" });
    const reviewToPublished = await addTransition(workflowId, { from_state: "review", to_state: "published", min_role: "editor", label: "Approve" });
    const contentType = await createContentType({ machine_name: `article_${suffix}`, label: "Article", base_type: "post", entity_type: "post", workflow_id: workflowId });
    contentTypeId = contentType.id;

    const otherWorkflow = await createWorkflow({ machine_name: `other_${suffix}`, label: "Other" });
    otherWorkflowId = otherWorkflow.id;
    await addState(otherWorkflowId, { state: "published", label: "Published", published: true });
    wrongTransitionId = (await addTransition(otherWorkflowId, { from_state: "draft", to_state: "published", min_role: "administrator" })).id;

    const contributor = await user("contributor", "contributor");
    const otherContributor = await user("contributor", "other");
    const author = await user("author", "author");
    const editor = await user("editor", "editor");

    const postId = await createPost({
      type: "post",
      title: "Live title",
      content: [{ id: "live", type: "paragraph", attrs: { text: "Live body" } }],
      excerpt: "Live excerpt",
      status: "draft",
      lang: "en",
    }, contributor.id);
    postIds.push(postId);
    await setEntityBundle("posts", postId, contentTypeId);
    await setMetaBatch(postId, { seo_title: "Live SEO", seo_description: "Live description" });

    const workingContent = [{ id: "working", type: "paragraph", attrs: { text: "Working body" } }];
    const revisionId = await saveWorkingRevision("posts", postId, {
      title: "Working title",
      content: workingContent,
      excerpt: "Working excerpt",
      moderationState: "draft",
      authorId: contributor.id,
      snapshot: {
        title: "Working title",
        content: workingContent,
        excerpt: "Working excerpt",
        slug: "working-title",
        seo: { seo_title: "Working SEO", seo_description: "Working description" },
      },
    });
    assert.ok(revisionId);
    assert.equal((await getPost(postId))?.title, "Live title");
    assert.equal((await getPostMeta(postId)).seo_title, "Live SEO");

    const initialView = await moderationView("posts", postId, null, contributor);
    assert.equal(initialView?.workingRevision?.id, revisionId);
    assert.equal(initialView?.workingRevision?.title, "Working title");
    assert.deepEqual(initialView?.workingRevision?.content, workingContent);
    assert.equal(initialView?.workingRevision?.excerpt, "Working excerpt");
    assert.deepEqual(initialView?.workingRevision?.snapshot, {
      title: "Working title", content: workingContent, excerpt: "Working excerpt",
      slug: "working-title", seo: { seo_title: "Working SEO", seo_description: "Working description" },
    });
    assert.equal(initialView?.liveTitle, "Live title");
    assert.deepEqual(initialView?.liveContent, [{ id: "live", type: "paragraph", attrs: { text: "Live body" } }]);
    assert.equal(initialView?.liveExcerpt, "Live excerpt");

    await assert.rejects(() => applyTransition("posts", postId, draftToReview.id, otherContributor, revisionId!), /permission/i);
    await assert.rejects(() => applyTransition("posts", postId, wrongTransitionId, editor, revisionId!), /does not belong/i);
    await assert.rejects(() => applyTransition("posts", postId, draftToPublished.id, contributor, revisionId!), /permission/i);
    await assert.rejects(() => applyTransition("posts", postId, draftToReview.id, contributor), /working revision id is required/i);
    await assert.rejects(() => applyTransition("posts", postId, draftToReview.id, contributor, revisionId! + 1000000), /stale/i);
    assert.equal(await moderationView("posts", postId, null, otherContributor), null);

    await applyTransition("posts", postId, draftToReview.id, contributor, revisionId!);
    assert.equal((await getPost(postId))?.status, "draft");
    assert.equal((await getPost(postId))?.title, "Live title");
    assert.equal((await moderationView("posts", postId, null, contributor))?.currentState, "review");

    await applyTransition("posts", postId, reviewToPublished.id, editor, revisionId!);
    const published = await getPost(postId);
    assert.equal(published?.status, "publish");
    assert.equal(published?.title, "Working title");
    assert.equal(published?.excerpt, "Working excerpt");
    assert.deepEqual(published?.content, workingContent);
    assert.equal((await getPostMeta(postId)).seo_title, "Working SEO");
    assert.equal((await getDb().one("SELECT is_working FROM revisions WHERE id=$1", revisionId))?.is_working, 0);

    const secondRevisionId = await saveWorkingRevision("posts", postId, {
      title: "Another working edit",
      content: [{ id: "another", type: "paragraph", attrs: { text: "Not live" } }],
      excerpt: "Not live",
      moderationState: "draft",
      authorId: contributor.id,
      snapshot: { title: "Another working edit", content: [], excerpt: "Not live" },
    });
    assert.ok(secondRevisionId);
    await assert.rejects(() => applyTransition("posts", postId, draftToReview.id, contributor, revisionId!), /stale/i);
    await applyTransition("posts", postId, draftToReview.id, contributor, secondRevisionId);
    assert.equal((await getPost(postId))?.status, "publish");
    assert.equal((await getPost(postId))?.title, "Working title");

    const authorPostId = await createPost({ type: "post", title: "Author draft", content: [], status: "draft" }, author.id);
    postIds.push(authorPostId);
    await setEntityBundle("posts", authorPostId, contentTypeId);
    const authorRevisionId = await saveWorkingRevision("posts", authorPostId, {
      title: "Author draft",
      content: [],
      excerpt: "",
      moderationState: "draft",
      authorId: author.id,
      snapshot: { title: "Author draft", content: [], excerpt: "" },
    });
    assert.ok(authorRevisionId);
    await applyTransition("posts", authorPostId, draftToPublished.id, author, authorRevisionId);
    assert.equal((await getPost(authorPostId))?.status, "publish");
    await assert.rejects(() => deleteState(workflowId, workflow.states[0].id), /initial/i);
    await assert.rejects(() => deleteState(workflowId, publishedState.id), /in use/i);

    const fallbackWorkflow = await createWorkflow({ machine_name: `fallback_${suffix}`, label: "Fallback" });
    fallbackWorkflowId = fallbackWorkflow.id;
    const fallbackPublishedState = await addState(fallbackWorkflowId, { state: "published", label: "Published", published: true, weight: 1 });
    const fallbackContentType = await createContentType({ machine_name: `fallback_article_${suffix}`, label: "Fallback article", base_type: "post", entity_type: "post", workflow_id: fallbackWorkflowId });
    fallbackContentTypeId = fallbackContentType.id;
    const fallbackPublishedPostId = await createPost({ type: "post", title: "Published without revisions", content: [], status: "publish" }, author.id);
    const fallbackDraftPostId = await createPost({ type: "post", title: "Draft without revisions", content: [], status: "draft" }, author.id);
    postIds.push(fallbackPublishedPostId, fallbackDraftPostId);
    await setEntityBundle("posts", fallbackPublishedPostId, fallbackContentTypeId);
    await setEntityBundle("posts", fallbackDraftPostId, fallbackContentTypeId);
    const fallbackPublishedView = await moderationView("posts", fallbackPublishedPostId, null, author);
    assert.equal(fallbackPublishedView?.currentState, "published");
    assert.equal(fallbackPublishedView?.workingRevision, null);
    assert.equal((await moderationView("posts", fallbackDraftPostId, null, author))?.currentState, "draft");
    assert.equal(await isWorkflowStateInUse(getDb(), fallbackWorkflowId, "published"), true);
    assert.equal(await isWorkflowStateInUse(getDb(), fallbackWorkflowId, "draft"), true);
    await assert.rejects(() => deleteState(fallbackWorkflowId, fallbackPublishedState.id), /in use/i);
    await assert.rejects(() => deleteWorkflow(fallbackWorkflowId), /cannot be deleted/i);

    const contributorPending = await pendingItems(contributor);
    const otherPending = await pendingItems(otherContributor);
    assert.ok(contributorPending.some((item) => item.entityId === postId));
    assert.ok(!otherPending.some((item) => item.entityId === postId));
  }
  finally {
    for (const id of postIds.reverse()) await deletePost(id);
    if (fallbackContentTypeId) await deleteContentType(fallbackContentTypeId);
    if (fallbackWorkflowId) await deleteWorkflow(fallbackWorkflowId);
    if (contentTypeId) await deleteContentType(contentTypeId);
    if (workflowId) await deleteWorkflow(workflowId);
    if (otherWorkflowId) await deleteWorkflow(otherWorkflowId);
    for (const id of userIds.reverse()) await getDb().execute("DELETE FROM users WHERE id=$1", id);
    await closeDb();
  }
});
