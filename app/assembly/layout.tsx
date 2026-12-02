import Link from "next/link";
import { getLocale } from "@/lib/i18n-server";
import { listTags } from "@/lib/assembly/search";
import { getAssemblySettings } from "@/lib/assembly/settings";
import { getAssemblyPhraseMap, getAssemblyTranslator } from "@/lib/assembly/phrases";
import { currentUser } from "@/lib/auth";
import AssemblyPhraseProvider from "@/components/assembly/AssemblyPhraseProvider";

export const dynamic = "force-dynamic";

export default async function AssemblyLayout({ children }: { children: React.ReactNode }) {
  const locale = getLocale();
  const phrases = await getAssemblyPhraseMap(locale);
  const tr = await getAssemblyTranslator(locale, phrases);
  const settings = await getAssemblySettings();
  const user = await currentUser();
  const tags = (await listTags()).slice(0, 12);
  if (!settings.enabled) return <div className="ry-assembly"><main className="ry-assembly-inner ry-assembly-main"><div className="ry-assembly-card">{tr("The assembly is currently unavailable.")}</div></main></div>;
  return (
    <div className="ry-assembly" data-testid="assembly-shell">
      <header className="ry-assembly-header">
        <div className="ry-assembly-inner">
          <Link href="/assembly" className="ry-assembly-brand">
            <span className="ry-assembly-mark" aria-hidden="true">◈</span>
            <span><strong>{tr("Assembly")}</strong><small>{tr("Community discussions")}</small></span>
          </Link>
          <nav aria-label={tr("Assembly navigation")} className="ry-assembly-nav">
            <Link href="/assembly">{tr("Forums")}</Link>
            <Link href="/assembly/recent">{tr("Recent")}</Link>
            <Link href="/assembly/members">{tr("Members")}</Link>
            <Link href="/assembly/search">{tr("Search")}</Link>
            <Link href="/assembly/activity">{tr("Activity")}</Link>
            {user ? <><Link href="/assembly/account">{tr("Account center")}</Link><Link href="/studio">{tr("Dashboard")}</Link></> : <Link href="/login">{tr("Sign in")}</Link>}
          </nav>
        </div>
      </header>
      <main className="ry-assembly-inner ry-assembly-main">
        <AssemblyPhraseProvider initialLocale={locale} initialPhrases={phrases}>{children}</AssemblyPhraseProvider>
      </main>
      <aside className="ry-assembly-inner ry-assembly-tags" aria-label={tr("Popular tags")}>
        <span>{tr("Popular tags")}:</span>
        {tags.map((tag) => <Link key={tag.id} href={`/assembly/search?tag=${encodeURIComponent(tag.tag)}`}>{tag.tag} <small>{tag.count}</small></Link>)}
      </aside>
      <footer className="ry-assembly-footer ry-assembly-inner">
        <Link href="/assembly/feed.xml">{tr("RSS feed")}</Link>
        <Link href="/assembly/sitemap-index.xml">{tr("Sitemap")}</Link>
        <Link href="/studio/assembly">{tr("Manage assembly")}</Link>
      </footer>
    </div>
  );
}
