import {useEffect, useState} from "react";
import {Search} from "lucide-react";
import {currentPath, navigateTo, NAVIGATE_EVENT, readNavigationPath} from "@/lib/router";
import {WalletConnect} from "@/components/WalletConnect";
import {Footer} from "@/components/Footer";
import {NotificationsButton} from "@/components/Notifications";
import {AccountMenu, HeaderNav, MobileNav} from "@/components/HeaderNav";
import {CommandPalette} from "@/components/CommandPalette";
import {useAppSnapshot} from "@/hooks/useAppSnapshot";

function navigate(event: React.MouseEvent<HTMLAnchorElement>, href: string) {
  event.preventDefault();
  navigateTo(href);
}

export function Shell({children}: {children: React.ReactNode}) {
  const [pathname, setPathname] = useState(() => currentPath());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const snapshot = useAppSnapshot();
  const publicPage = pathname === "/" || pathname === "/maintenance";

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
      <div className="min-h-screen bg-ground text-fg">
        {children}
        <Footer />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-ground text-fg">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[80] focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-primary">
        Skip to content
      </a>
      <header className="sticky top-0 z-30 border-b border-[rgb(var(--c-line)/0.07)] bg-ground/90 backdrop-blur-xl">
        <div className="px-4 md:px-8"><div className="mx-auto flex h-16 max-w-[1280px] items-center gap-6">
          <a href="/home" onClick={(event) => navigate(event, "/home")} aria-label="Nexora overview" className="flex shrink-0 items-center gap-2.5 text-fg">
            <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
              <rect width="28" height="28" rx="7" fill="currentColor" />
              <path d="M8 20.5V7.5h3.2l5.8 8.3V7.5h3v13h-3.1L11 12.1v8.4z" fill="rgb(var(--c-ground))" />
            </svg>
            <span className="text-[17px] font-semibold tracking-[-0.02em]">Nexora</span>
          </a>

          <HeaderNav pathname={pathname} />

          <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="hidden h-10 items-center gap-2.5 rounded-[10px] px-3 text-[14px] text-muted transition-colors hover:text-fg md:flex"
              style={{boxShadow: "inset 0 0 0 1px rgb(var(--c-line) / 0.1)"}}
            >
              <Search size={15} aria-hidden="true" />
              Search
              <kbd className="font-sans text-[12px] text-faint">⌘K</kbd>
            </button>
            <button type="button" onClick={() => setPaletteOpen(true)} className="secondary-button min-h-11 w-11 px-0 md:hidden" aria-label="Search">
              <Search size={16} aria-hidden="true" />
            </button>
            <NotificationsButton items={snapshot.data?.notifications ?? []} />
            <AccountMenu pathname={pathname} />
            <WalletConnect />
            <MobileNav pathname={pathname} />
          </div>
        </div>
        </div>

        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      </header>

      <main id="main" className="relative px-4 pb-16 pt-7 md:px-8 md:pt-10">
        <div className="mx-auto max-w-[1280px]">
          <section className="min-w-0">{children}</section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
