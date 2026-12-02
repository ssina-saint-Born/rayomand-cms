import { getSettings } from "@/lib/options";
import { getMenuByLocation } from "@/lib/menus";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import { getContentLanguage, getCurrentPath } from "@/lib/i18n-server";
import { ensureDefaultLanguage, switcherLinksForPath } from "@/lib/languages";
import ThemeHeader from "@/components/site/theme/ThemeHeader";
import ThemeFooter from "@/components/site/theme/ThemeFooter";
import { ThemeStyles, themeScopeClass, themeStyleObject } from "@/components/site/theme/ThemeStyles";
import { MagazineShell } from "@/components/site/theme/CodedShells";
import ChatDeskWidget from "@/components/chatdesk/ChatDeskWidget";
import { currentUser } from "@/lib/auth";
export const dynamic = "force-dynamic";
export default async function SiteLayout({ children }: {
    children: React.ReactNode;
}) {
    const settings = (await getSettings());
    const { theme, shell } = await resolveActiveTheme(settings.theme);
    const menu = (await getMenuByLocation("primary"));
    await ensureDefaultLanguage();
    const lang = await getContentLanguage();
    const viewer = await currentUser();
    const path = getCurrentPath();
    const langLinks = await switcherLinksForPath(lang, path, viewer);

    // Route 2: a coded theme renders its own shell. Everything else uses the
    // declarative header/main/footer frame below.
    if (shell === "magazine") {
        return (<div className={themeScopeClass(theme)} style={themeStyleObject(theme)}>
          <ThemeStyles />
          <MagazineShell theme={theme} settings={settings} menu={menu} langLinks={langLinks}>{children}</MagazineShell>
          <ChatDeskWidget path={path} />
        </div>);
    }

    return (<div className={`${themeScopeClass(theme)} min-h-screen flex flex-col`} style={themeStyleObject(theme)}>
      <ThemeStyles />
      <ThemeHeader settings={settings} theme={theme} menu={menu} langLinks={langLinks}/>
      <main className={`rm-theme-main flex-1${theme.layout.contentWidth === "wide" ? " rm-theme-main-wide" : ""}`}>{children}</main>
      <ThemeFooter settings={settings} theme={theme}/>
      <ChatDeskWidget path={path} />
    </div>);
}
