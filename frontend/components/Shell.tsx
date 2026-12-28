import {useEffect, useState} from "react";
import {Search} from "lucide-react";
import {findNav} from "@/lib/data";
import {currentPath, navigateTo, NAVIGATE_EVENT, readNavigationPath} from "@/lib/router";
import {WalletConnect} from "@/components/WalletConnect";
import {Footer} from "@/components/Footer";
import {NotificationsButton} from "@/components/Notifications";
import {HeaderNav, MobileNav} from "@/components/HeaderNav";
import {CommandPalette} from "@/components/CommandPalette";
import {useAppSnapshot} from "@/hooks/useAppSnapshot";

function navigate(event: React.MouseEvent<HTMLAnchorElement>, href: string) {
  event.preventDefault();
  navigateTo(href);
}

export function Shell({children}: {children: React.ReactNode}) {
  const [pathname, setPathname] = useState(() => currentPath());
  const [scrolled, setScrolled] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const snapshot = useAppSnapshot();
  const publicPage = pathname === "/" || pathname === "/maintenance";
  const activeNav = findNav(pathname);

  useEffect(() => {
    const handleLocation = (event: Event) => setPathname(readNavigationPath(event));
    window.addEventListener("popstate", handleLocation);
    window.addEventListener(NAVIGATE_EVENT, handleLocation);
    return () => {
      window.removeEventListener("popstate", handleLocation);
      window.removeEventListener(NAVIGATE_EVENT, handleLocation);
    };
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, {passive: true});
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (publicPage) {
    return (
      <div className="min-h-screen overflow-hidden bg-void text-slate-100">
        {children}
        <Footer />
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-hidden bg-void text-slate-100">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_50%_-10%,rgba(155,92,246,0.16),transparent_38rem),radial-gradient(circle_at_85%_45%,rgba(110,231,183,0.05),transparent_28rem)]" />
      <div className="pointer-events-none fixed inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0icmdiYSgyNTUsMjU1LDAsMC4wMTUpIiBzdHJva2Utd2lkdGg9IjEiLz48L3BhdHRlcm4+PC9kZWZzPjxyZWN0IHdpZHRoPSIxMDAlIiBoZWlnaHQ9IjEwMCUiIGZpbGw9InVybCgjZ3JpZCkiLz48L3N2Zz4=')] opacity-30" />

      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[80] focus:rounded-md focus:bg-plasma focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white">
        Skip to content
      </a>
      <header className={`sticky top-0 z-30 border-b border-white/[0.08] bg-void/85 px-3 backdrop-blur-2xl transition-all duration-300 sm:px-4 md:px-6 ${scrolled ? "py-2 shadow-[0_8px_32px_rgba(0,0,0,0.2)]" : "py-3 md:py-4"}`}>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-plasma/25 to-transparent" />
        <div className="mx-auto flex max-w-[1680px] items-center gap-3 sm:gap-4">
          <a href="/home" onClick={(event) => navigate(event, "/home")} className="group flex shrink-0 items-center gap-2.5">
            <span className="relative flex h-8 w-8 items-center justify-center rounded-xl bg-plasma text-sm font-bold text-white shadow-[0_0_14px_rgba(155,92,246,0.18)] transition-colors duration-200 group-hover:bg-violet">
              N
              <span className="pointer-events-none absolute inset-0 rounded-xl ring-1 ring-inset ring-white/20" />
            </span>
            <img src="/nexora-wordmark-tight.png" alt="Nexora" className={`hidden w-auto transition-all duration-300 sm:block ${scrolled ? "h-5" : "h-6 sm:h-7"}`} />
          </a>

          <HeaderNav pathname={pathname} />

          {activeNav ? (
            <div className="hidden min-w-0 items-center gap-2 sm:flex lg:hidden">
              <span className="h-4 w-px bg-white/[0.14]" />
              {activeNav.group ? <span className="hidden text-[15px] font-medium text-slate-500 md:inline">{activeNav.group} /</span> : null}
              <span className="truncate text-[15px] font-semibold text-white">{activeNav.item.label}</span>
            </div>
          ) : null}

          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="hidden items-center gap-2 rounded-md border border-white/[0.1] bg-white/[0.025] px-3 py-2.5 text-[15px] text-slate-400 transition-colors hover:border-plasma/30 hover:text-white md:flex"
            >
              <Search size={15} aria-hidden="true" />
              <span>Search</span>
              <kbd className="rounded-md border border-white/[0.1] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-500">⌘K</kbd>
            </button>
            <button type="button" onClick={() => setPaletteOpen(true)} className="secondary-button min-h-11 px-3 md:hidden" aria-label="Search">
              <Search size={16} />
            </button>
            <NotificationsButton items={snapshot.data?.notifications ?? []} />
            <WalletConnect />
            <MobileNav pathname={pathname} />
          </div>
        </div>

        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      </header>

      <main id="main" className="relative px-4 py-7 md:px-6 md:py-10">
        <div className="mx-auto max-w-[1680px]">
          <section className="min-w-0 animate-fade-in">{children}</section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
