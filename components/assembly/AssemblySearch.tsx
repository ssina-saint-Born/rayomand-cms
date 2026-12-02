"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/client";
import { useAssemblyI18n } from "@/components/assembly/AssemblyPhraseProvider";

export default function AssemblySearch({ initialQuery = "", initialTag = "" }: { initialQuery?: string; initialTag?: string }) {
  const { t: tr } = useAssemblyI18n();
  const [query, setQuery] = useState(initialQuery || initialTag);
  const [tag, setTag] = useState(initialTag);
  const [results, setResults] = useState<any>({ topics: [], posts: [], members: [] });
  const [searched, setSearched] = useState(false);
  useEffect(() => {
    if (!query && !tag) return;
    const timer = setTimeout(() => {
      const path = tag
        ? `/api/assembly/topics?tag=${encodeURIComponent(tag)}&limit=100`
        : `/api/assembly/search?q=${encodeURIComponent(query)}`;
      api<any>(path).then((data) => {
        setResults(tag ? { topics: data.items || [], posts: [], members: [] } : data);
        setSearched(true);
      }).catch(() => undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [query, tag]);
  return (
    <div data-testid="assembly-search">
      <form className="ry-assembly-search" onSubmit={(e) => { e.preventDefault(); setTag(""); setSearched(true); }}>
        <input aria-label={tr("Search")} value={query} onChange={(e) => { setQuery(e.target.value); setTag(""); }} placeholder={tr("Search discussions, replies, and members…")} />
      </form>
      {tag ? <p className="ry-assembly-tag-row">{tr("Tag")}: #{tag} <Link href="/assembly/search">{tr("Clear")}</Link></p> : null}
      {searched ? <div className="ry-assembly-grid">
        <section><h2>{tr("Topics")}</h2>{results.topics.map((topic: any) => <p key={topic.id}><Link href={`/assembly/t/${topic.slug}`}>{topic.title}</Link></p>)}{!results.topics.length && <p>{tr("No results")}</p>}</section>
        {!tag ? <><section><h2>{tr("Replies")}</h2>{results.posts.map((post: any) => <p key={post.id}><Link href={`/assembly/t/${post.topic_slug}#post-${post.id}`}>{post.topic_title}</Link> — {post.body.replace(/<[^>]*>/g, "").slice(0, 120)}</p>)}{!results.posts.length && <p>{tr("No results")}</p>}</section>
        <section><h2>{tr("Members")}</h2>{results.members.map((member: any) => <p key={member.id}><Link href={`/assembly/members/${member.username}`}>{member.display_name || member.username}</Link></p>)}{!results.members.length && <p>{tr("No results")}</p>}</section></> : null}
      </div> : null}
    </div>
  );
}
