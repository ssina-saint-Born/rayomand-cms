import Link from "next/link";
import { formatDate } from "@/lib/format";

type Translate = (value: string) => string;

export interface AssemblyTopic {
  id: number;
  slug: string;
  title: string;
  topic_type?: string;
  solved?: number | boolean | string;
  posts?: number;
  views?: number;
  answers?: number;
  created_at?: string | null;
  last_post_at?: string | null;
  excerpt?: string;
  meta_description?: string;
  tags?: string[] | string;
  prefix?: string;
}

interface ForumTopicsViewProps {
  topics: AssemblyTopic[];
  layout: number;
  tr: Translate;
}

export default function ForumTopicsView({ topics, layout, tr }: ForumTopicsViewProps) {
  const selectedLayout = Math.max(1, Math.min(5, Math.trunc(Number(layout)) || 1));
  if (!topics.length) return <p className="ry-assembly-topics-empty">{tr("No discussions yet.")}</p>;

  if (selectedLayout === 2) {
    return <div className="ry-assembly-topic-grid" data-layout="2">
      {topics.map((topic) => {
        const excerpt = topicExcerpt(topic, 130);
        return <article className={`ry-assembly-topic-card${isSticky(topic) ? " is-sticky" : ""}${isSolved(topic) ? " is-solved" : ""}`} key={topic.id}>
          <div className="ry-assembly-topic-card-top"><TopicLabels topic={topic} tr={tr} /></div>
          <h3><Link href={`/assembly/t/${topic.slug}`}>{topic.title}</Link></h3>
          {excerpt ? <p>{excerpt}</p> : null}
          <footer>
            <span><strong>{count(topic.posts)}</strong> {tr("replies")}</span>
            <span><strong>{count(topic.views)}</strong> {tr("views")}</span>
            <time dateTime={topic.last_post_at || undefined}>{formatDate(String(topic.last_post_at || ""))}</time>
          </footer>
        </article>;
      })}
    </div>;
  }

  if (selectedLayout === 3) {
    return <ol className="ry-assembly-qa-list" data-layout="3" aria-label={tr("Questions and discussions")}>
      {topics.map((topic) => {
        const question = topic.topic_type === "question";
        const excerpt = topicExcerpt(topic, 150);
        return <li className={`ry-assembly-qa-item${isSolved(topic) ? " is-solved" : ""}`} key={topic.id}>
          <div className="ry-assembly-qa-score">
            <strong>{question ? count(topic.answers) : count(topic.posts)}</strong>
            <span>{question ? tr("answers") : tr("replies")}</span>
            {question ? <span className="ry-assembly-qa-status">{isSolved(topic) ? tr("Solved") : tr("Unanswered")}</span> : null}
          </div>
          <div className="ry-assembly-qa-content">
            <TopicLabels topic={topic} tr={tr} />
            <h3><Link href={`/assembly/t/${topic.slug}`}>{topic.title}</Link></h3>
            {excerpt ? <p>{excerpt}</p> : null}
            <div className="ry-assembly-qa-meta">
              <span>{count(topic.views)} {tr("views")}</span>
              <span>{tr("Started")} {formatDate(String(topic.created_at || ""))}</span>
              <span>{tr("Latest activity")} {formatDate(String(topic.last_post_at || ""))}</span>
            </div>
          </div>
        </li>;
      })}
    </ol>;
  }

  if (selectedLayout === 4) {
    const activityTopics = [...topics].sort((first, second) =>
      Number(isSticky(second)) - Number(isSticky(first))
      || activityTime(second) - activityTime(first)
      || second.id - first.id,
    );
    return <ol className="ry-assembly-activity-threads" data-layout="4" aria-label={tr("Latest activity")}>
      {activityTopics.map((topic) => <li className={`ry-assembly-activity-thread${isSticky(topic) ? " is-sticky" : ""}`} key={topic.id}>
        <span className="ry-assembly-activity-rail" aria-hidden="true" />
        <div className="ry-assembly-activity-copy">
          <div className="ry-assembly-activity-kicker"><TopicLabels topic={topic} tr={tr} /><span>{tr("Active thread")}</span></div>
          <h3><Link href={`/assembly/t/${topic.slug}`}>{topic.title}</Link></h3>
          <div className="ry-assembly-activity-branch">
            <span className="ry-assembly-activity-node" aria-hidden="true" />
            <p><strong>{count(topic.posts)} {tr("replies")}</strong><span>{count(topic.views)} {tr("views")}</span></p>
          </div>
          <p className="ry-assembly-activity-started">{tr("Started")} {formatDate(String(topic.created_at || ""))}</p>
        </div>
        <time className="ry-assembly-activity-time" dateTime={topic.last_post_at || undefined}>
          <strong>{formatDate(String(topic.last_post_at || ""), "M j, Y")}</strong>
          <span>{tr("Latest reply")}</span>
        </time>
      </li>)}
    </ol>;
  }

  if (selectedLayout === 5) {
    return <div className="ry-assembly-editorial-list" data-layout="5">
      {topics.map((topic, index) => <article className="ry-assembly-editorial-item" key={topic.id}>
        <span className="ry-assembly-editorial-number" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
        <div className="ry-assembly-editorial-content">
          <div className="ry-assembly-editorial-kicker"><TopicLabels topic={topic} tr={tr} /><span>{tr("Started")} {formatDate(String(topic.created_at || ""))}</span></div>
          <h3><Link href={`/assembly/t/${topic.slug}`}>{topic.title}</Link></h3>
          <p className="ry-assembly-editorial-excerpt">{topicExcerpt(topic, 280)}</p>
          <TopicTags topic={topic} tr={tr} />
          <footer>
            <div><span><strong>{count(topic.posts)}</strong> {tr("replies")}</span><span><strong>{count(topic.views)}</strong> {tr("views")}</span></div>
            <Link className="ry-assembly-editorial-more" href={`/assembly/t/${topic.slug}`}>{tr("Read discussion")}</Link>
          </footer>
        </div>
      </article>)}
    </div>;
  }

  return <ol className="ry-assembly-topic-list ry-assembly-topics-compact" data-layout="1" aria-label={tr("Discussions")}>
    {topics.map((topic) => <li className="ry-assembly-topic-row" key={topic.id}>
      <div className="ry-assembly-topic-main"><TopicLabels topic={topic} tr={tr} /><Link href={`/assembly/t/${topic.slug}`}>{topic.title}</Link></div>
      <div className="ry-assembly-topic-counts"><span><strong>{count(topic.posts)}</strong> {tr("replies")}</span><span><strong>{count(topic.views)}</strong> {tr("views")}</span></div>
      <time dateTime={topic.last_post_at || undefined}>{formatDate(String(topic.last_post_at || ""))}</time>
    </li>)}
  </ol>;
}

function TopicLabels({ topic, tr }: { topic: AssemblyTopic; tr: Translate }) {
  return <div className="ry-assembly-topic-labels">
    {topic.prefix ? <span className="ry-assembly-tag">{topic.prefix}</span> : null}
    {isSticky(topic) ? <span className="ry-assembly-tag">{tr("Sticky")}</span> : null}
    {topic.topic_type === "question" ? <span className={`ry-assembly-tag${isSolved(topic) ? " is-solved" : ""}`}>{isSolved(topic) ? tr("Solved") : tr("Question")}</span> : null}
  </div>;
}

function TopicTags({ topic, tr }: { topic: AssemblyTopic; tr: Translate }) {
  const tags = topicTags(topic);
  if (!tags.length) return null;
  return <div className="ry-assembly-tag-row ry-assembly-editorial-tags">
    {tags.map((tag) => <Link key={tag} href={`/assembly/search?tag=${encodeURIComponent(tag)}`}>#{tag}</Link>)}
  </div>;
}

function topicExcerpt(topic: AssemblyTopic, length: number): string {
  const value = String(topic.excerpt || topic.meta_description || "").replace(/\s+/g, " ").trim();
  return value.length > length ? `${value.slice(0, length).trimEnd()}…` : value;
}

function topicTags(topic: AssemblyTopic): string[] {
  let value: unknown = topic.tags || [];
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return []; }
  }
  return Array.isArray(value) ? value.map((tag) => String(tag || "").trim()).filter(Boolean).slice(0, 10) : [];
}

function count(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
}

function isSticky(topic: AssemblyTopic): boolean {
  return topic.topic_type === "sticky";
}

function isSolved(topic: AssemblyTopic): boolean {
  return topic.solved === true || topic.solved === 1 || topic.solved === "1";
}

function activityTime(topic: AssemblyTopic): number {
  const timestamp = Date.parse(String(topic.last_post_at || ""));
  return Number.isFinite(timestamp) ? timestamp : 0;
}
