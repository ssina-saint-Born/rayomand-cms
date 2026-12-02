import Link from "next/link";
import { getTranslator } from "@/lib/i18n-server";
import type { LanguageLink } from "@/lib/languages";

// Public language switcher. Renders the languages the site publishes in, links
// each to the translation of the current page when one exists (falling back to
// that language's home), and marks the active one. Styled to sit inside the
// theme header alongside the other nav links.
export default function LanguageSwitcher({ links, compact = false }: {
    links: LanguageLink[];
    compact?: boolean;
}) {
    const tr = getTranslator();
    if (!links || links.length < 2) return null;
    return (
        <div className="rm-lang-switch" role="group" aria-label={tr("Language")}>
            {links.map((l) => (
                <Link
                    key={l.slug}
                    href={l.url}
                    hrefLang={l.slug}
                    lang={l.slug}
                    dir={l.is_rtl ? "rtl" : "ltr"}
                    data-active={l.current}
                    data-missing={!l.has_translation}
                    aria-current={l.current ? "true" : undefined}
                    title={l.has_translation ? l.name : tr("{0} (no translation)", { "0": l.name })}
                >
                    {!compact && <span className="rm-lang-flag" aria-hidden="true">{l.flag}</span>}
                    <span>{l.name}</span>
                </Link>
            ))}
        </div>
    );
}
