import type { ReactNode } from "react";
import { formatDate } from "@/lib/format";
import ReplyComposer from "@/components/assembly/ReplyComposer";
import PostActions from "@/components/assembly/PostActions";
import PostAttachmentManager from "@/components/assembly/PostAttachmentManager";

type Translate = (value: string) => string;

export interface AssemblyPost {
  id: number;
  user_id?: number | null;
  parent_id?: number | string | null;
  is_first_post?: number | boolean;
  is_answer?: number | boolean;
  display_name?: string | null;
  guest_name?: string | null;
  body?: string;
  created_at?: string | null;
  status?: string;
  private?: number | boolean;
  likes?: number;
  votes?: number;
  attachments?: unknown;
}

interface DiscussionViewProps {
  posts: AssemblyPost[];
  question: boolean;
  threadedNesting: number;
  tr: Translate;
  reactions: Record<string, Record<string, number>>;
  canReply: boolean;
  canReact: boolean;
  canAnswer: boolean;
  canModerate: boolean;
  topicId: number;
  forumId: number;
  signedIn: boolean;
  viewerId: number;
  canAttach: boolean;
  attachmentMax: number;
  canPrivate: boolean;
}

interface ThreadNode {
  post: AssemblyPost;
  children: ThreadNode[];
}

interface AttachmentLink {
  mediaId: number;
  filename: string;
  size: string;
  bytes: number;
}

export default function DiscussionView({
  posts, question, threadedNesting, tr, reactions, canReply, canReact, canAnswer,
  canModerate, topicId, forumId, signedIn, viewerId, canAttach, attachmentMax, canPrivate,
}: DiscussionViewProps) {
  const nesting = Math.max(1, Math.min(10, Math.trunc(Number(threadedNesting)) || 1));
  const firstPost = posts.find((post) => flag(post.is_first_post)) || posts[0];
  const replies = posts.filter((post) => post.id !== firstPost?.id);
  const nodes = new Map<number, ThreadNode>();
  for (const post of replies) nodes.set(post.id, { post, children: [] });

  const roots: ThreadNode[] = [];
  for (const node of nodes.values()) {
    const parentId = positiveId(node.post.parent_id);
    const parent = parentId ? nodes.get(parentId) : undefined;
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }

  const acceptedNodes = replies
    .filter((post) => flag(post.is_answer) && !flag(post.is_first_post))
    .map((post) => nodes.get(post.id))
    .filter((node): node is ThreadNode => !!node)
    .sort((first, second) => answerScore(second, reactions) - answerScore(first, reactions)
      || postTime(first.post) - postTime(second.post)
      || first.post.id - second.post.id);

  const promoted = new Set<number>();
  const collectPromoted = (node: ThreadNode) => {
    if (promoted.has(node.post.id)) return;
    promoted.add(node.post.id);
    for (const child of node.children) collectPromoted(child);
  };
  for (const node of acceptedNodes) collectPromoted(node);

  const normalRoots = roots
    .filter((node) => !promoted.has(node.post.id))
    .sort((first, second) => question
      ? answerScore(second, reactions) - answerScore(first, reactions)
        || postTime(first.post) - postTime(second.post)
        || first.post.id - second.post.id
      : postTime(first.post) - postTime(second.post) || first.post.id - second.post.id);

  const visited = new Set<number>();
  const renderNode = (node: ThreadNode, depth: number): ReactNode => {
    if (visited.has(node.post.id)) return null;
    visited.add(node.post.id);
    const nested = depth < nesting;
    return <li
      className="ry-assembly-thread-node"
      key={node.post.id}
      data-depth={depth}
      data-parent-id={positiveId(node.post.parent_id)}
    >
      <PostCard
        post={node.post}
        isFirst={false}
        tr={tr}
        reactions={reactions[String(node.post.id)] || {}}
        canReply={canReply}
        canReact={canReact}
        canAnswer={canAnswer}
        canModerate={canModerate}
        topicId={topicId}
        forumId={forumId}
        signedIn={signedIn}
        viewerId={viewerId}
        canAttach={canAttach}
        attachmentMax={attachmentMax}
        canPrivate={canPrivate}
      />
      {node.children.length ? nested
        ? <ol className="ry-assembly-thread-children">{node.children.map((child) => renderNode(child, depth + 1))}</ol>
        : <>{node.children.map((child) => renderNode(child, nesting))}</>
        : null}
    </li>;
  };

  const acceptedContent = acceptedNodes.map((node) => renderNode(node, 1));
  const normalContent = normalRoots.map((node) => renderNode(node, 1));
  // Missing parents and malformed cycles must never hide replies or recurse forever.
  const fallbackContent = Array.from(nodes.values())
    .filter((node) => !promoted.has(node.post.id) && !visited.has(node.post.id))
    .map((node) => renderNode(node, 1));
  const hasOtherReplies = replies.some((post) => !promoted.has(post.id));

  return <div className="ry-assembly-discussion" data-threaded-nesting={nesting}>
    {firstPost ? <PostCard
      post={firstPost}
      isFirst
      tr={tr}
      reactions={reactions[String(firstPost.id)] || {}}
      canReply={canReply}
      canReact={canReact}
      canAnswer={false}
      canModerate={canModerate}
      topicId={topicId}
      forumId={forumId}
      signedIn={signedIn}
      viewerId={viewerId}
      canAttach={canAttach}
      attachmentMax={attachmentMax}
      canPrivate={canPrivate}
    /> : null}
    {acceptedNodes.length ? <section className="ry-assembly-answer-section" aria-labelledby="assembly-accepted-answer-heading">
      <h2 id="assembly-accepted-answer-heading">{acceptedNodes.length > 1 ? tr("Accepted answers") : tr("Accepted answer")}</h2>
      <ol className="ry-assembly-discussion-thread ry-assembly-accepted-thread">{acceptedContent}</ol>
    </section> : null}
    {!question || hasOtherReplies || !replies.length ? <section className="ry-assembly-replies-section" aria-labelledby="assembly-replies-heading">
      <h2 id="assembly-replies-heading">{question ? tr("Answers") : tr("Replies")} <span>{replies.length}</span></h2>
      <ol className="ry-assembly-discussion-thread">{normalContent}{fallbackContent}</ol>
      {!replies.length ? <p className="ry-assembly-card">{tr("No replies yet.")}</p> : null}
    </section> : null}
  </div>;
}

function PostCard({ post, isFirst, tr, reactions, canReply, canReact, canAnswer, canModerate, topicId, forumId, signedIn, viewerId, canAttach, attachmentMax, canPrivate }: {
  post: AssemblyPost;
  isFirst: boolean;
  tr: Translate;
  reactions: Record<string, number>;
  canReply: boolean;
  canReact: boolean;
  canAnswer: boolean;
  canModerate: boolean;
  topicId: number;
  forumId: number;
  signedIn: boolean;
  viewerId: number;
  canAttach: boolean;
  attachmentMax: number;
  canPrivate: boolean;
}) {
  const accepted = flag(post.is_answer) && !isFirst;
  const status = String(post.status || "approved");
  return <article
    className={`ry-assembly-post${isFirst ? " is-first-post" : ""}${accepted ? " is-answer" : ""}`}
    id={`post-${post.id}`}
    data-testid="assembly-post"
    data-answer={accepted ? "true" : undefined}
  >
    <header>
      <strong>{post.display_name || post.guest_name || tr("Guest")}</strong>
      <time dateTime={post.created_at || undefined}>{formatDate(String(post.created_at || ""))}</time>
      {isFirst ? <span className="ry-assembly-tag">{tr("Author")}</span> : null}
      {accepted ? <span className="ry-assembly-tag ry-assembly-answer-badge">{tr("Best answer")}</span> : null}
      {status !== "approved" ? <span className="ry-assembly-tag">{tr(status)}</span> : null}
      {flag(post.private) ? <span className="ry-assembly-tag">{tr("Private")}</span> : null}
    </header>
    <div className="ry-assembly-post-body" dangerouslySetInnerHTML={{ __html: String(post.body || "") }} />
    <PostAttachments attachments={post.attachments} tr={tr} />
    <footer>
      <PostActions postId={post.id} topicId={topicId} canReact={canReact} canAnswer={canAnswer}
        canModerate={canModerate} signedIn={signedIn} reactions={reactions} />
      {signedIn && canAttach && (canModerate || Number(post.user_id) === viewerId) ? <PostAttachmentManager
        postId={post.id}
        forumId={forumId}
        maxFiles={attachmentMax}
        initial={attachmentLinks(post.attachments, tr).map((file) => ({ id: file.mediaId, filename: file.filename, size: file.bytes }))}
      /> : null}
      {signedIn && canReply && !isFirst ? <details className="ry-assembly-inline-reply">
        <summary>{tr("Reply")}</summary>
        <ReplyComposer topicId={topicId} parentId={post.id} forumId={forumId} attachmentMax={attachmentMax} canPrivate={canPrivate} {...(canAttach ? { canAttach: true } : {})} />
      </details> : null}
    </footer>
  </article>;
}

function PostAttachments({ attachments, tr }: { attachments: unknown; tr: Translate }) {
  const items = attachmentLinks(attachments, tr);
  if (!items.length) return null;
  return <div className="ry-assembly-post-attachments">
    <span className="ry-assembly-attachment-label">{tr("Attachments")}</span>
    <ul>
      {items.map((item, index) => <li key={`${item.mediaId}-${index}`}>
        <a href={`/api/assembly/attachments/${item.mediaId}`}>
          <span className="ry-assembly-attachment-name">{item.filename}</span>
          {item.size ? <span className="ry-assembly-attachment-size">{item.size}</span> : null}
        </a>
      </li>)}
    </ul>
  </div>;
}

function attachmentLinks(value: unknown, tr: Translate): AttachmentLink[] {
  let input: unknown = value;
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { return []; }
  }
  if (!Array.isArray(input)) return [];
  const result: AttachmentLink[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const mediaId = Number(record.media_id ?? record.mediaId ?? record.id);
    if (!Number.isSafeInteger(mediaId) || mediaId <= 0) continue;
    const rawFilename = record.filename ?? record.name ?? record.file_name;
    const filename = typeof rawFilename === "string" && rawFilename.trim() ? rawFilename.trim() : tr("Attachment");
    const rawBytes = Math.max(0, Number(record.size ?? record.file_size ?? record.bytes) || 0);
    result.push({ mediaId, filename, size: attachmentSize(rawBytes), bytes: rawBytes });
  }
  return result;
}

function attachmentSize(value: unknown): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB|KiB|MiB|GiB)$/i.test(trimmed)) return trimmed;
  }
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let amount = bytes / 1024;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  return `${amount >= 10 ? Math.round(amount) : amount.toFixed(1)} ${units[unit]}`;
}

function answerScore(node: ThreadNode, reactions: Record<string, Record<string, number>>, seen = new Set<number>()): number {
  if (seen.has(node.post.id)) return 0;
  seen.add(node.post.id);
  const counts = reactions[String(node.post.id)] || {};
  const reactionScore = Math.max(0, Number(counts.useful) || 0) + Math.max(0, Number(counts.like) || 0) + Math.max(0, Number(counts.love) || 0);
  const ownScore = Math.max(Math.max(0, Number(node.post.likes) || 0), reactionScore) + Math.max(0, Number(node.post.votes) || 0);
  const descendantScore = node.children.reduce((best, child) => Math.max(best, answerScore(child, reactions, new Set(seen))), 0);
  return Math.max(ownScore, descendantScore);
}

function positiveId(value: unknown): number {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function flag(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

function postTime(post: AssemblyPost): number {
  const timestamp = Date.parse(String(post.created_at || ""));
  return Number.isFinite(timestamp) ? timestamp : 0;
}
