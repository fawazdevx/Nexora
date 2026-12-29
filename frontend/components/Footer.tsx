import {useEffect, useState} from "react";
import {GitFork, Mail} from "lucide-react";
import {homeItem, navGroups, primaryNav} from "@/lib/data";
import {navigateTo} from "@/lib/router";
import {apiGet} from "@/lib/api";

const linkGroups = [
  {title: "Nexora", links: [homeItem, ...primaryNav]},
  ...navGroups.filter((group) => group.menu).map((group) => ({title: group.label, links: group.items}))
];

function XGlyph({size = 16}: {size?: number}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24h-6.66l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
    </svg>
  );
}

const socialLinks = [
  {label: "X", href: import.meta.env.VITE_NEXORA_X_URL || "https://x.com/nexorafi", icon: XGlyph},
  {label: "GitHub", href: import.meta.env.VITE_NEXORA_GITHUB_URL || "https://github.com/fawazdevx/Nexora", icon: GitFork},
  {label: "Contact", href: "mailto:nexora.protocol@gmail.com", icon: Mail}
];

function navigate(event: React.MouseEvent<HTMLAnchorElement>, href: string) {
  if (href.startsWith("http") || href.startsWith("mailto:")) return;
  event.preventDefault();
  navigateTo(href);
}

export function Footer() {
  const [apiReachable, setApiReachable] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    function check() {
      apiGet("/api/readiness")
        .then(() => !cancelled && setApiReachable(true))
        .catch(() => !cancelled && setApiReachable(false));
    }
    check();
    const id = window.setInterval(check, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  const statusOnline = apiReachable === true;
  const statusLabel = apiReachable === null ? "Checking the API…" : statusOnline ? "API connected" : "API not reachable";
  const dotClass = statusOnline ? "bg-mint" : apiReachable === false ? "bg-amber" : "bg-faint";

  return (
    <footer className="mt-8 border-t border-[rgb(var(--c-line)/0.07)] px-4 pb-10 pt-12 md:px-8">
      <div className="mx-auto flex max-w-[1280px] flex-wrap gap-x-16 gap-y-10">
        <div className="flex min-w-[240px] flex-[1_1_240px] flex-col gap-3 text-[14px]">
          <span className="flex items-center gap-2.5 text-fg">
            <svg width="22" height="22" viewBox="0 0 28 28" aria-hidden="true">
              <rect width="28" height="28" rx="7" fill="currentColor" />
              <path d="M8 20.5V7.5h3.2l5.8 8.3V7.5h3v13h-3.1L11 12.1v8.4z" fill="rgb(var(--c-ground))" />
            </svg>
            <span className="text-[16px] font-semibold tracking-[-0.02em]">Nexora</span>
          </span>
          <p className="max-w-[280px] text-muted">USDC wallets with spending rules for AI agents, on Arc.</p>
          <span className="flex items-center gap-2 text-muted">
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
            {statusLabel}
          </span>
          <div className="mt-1 flex gap-2">
            {socialLinks.map((link) => {
              const Icon = link.icon;
              const external = link.href.startsWith("http");
              return (
                <a
                  key={link.label}
                  href={link.href}
                  target={external ? "_blank" : undefined}
                  rel={external ? "noreferrer" : undefined}
                  aria-label={link.label}
                  className="secondary-button min-h-10 w-10 px-0"
                >
                  <Icon size={15} aria-hidden="true" />
                </a>
              );
            })}
          </div>
        </div>

        {linkGroups.map((group) => (
          <nav key={group.title} aria-label={`${group.title} links`} className="flex min-w-[140px] flex-col gap-2.5 text-[14px]">
            <p className="font-medium text-faint">{group.title}</p>
            {group.links.map((link) => (
              <a key={link.href} href={link.href} onClick={(event) => navigate(event, link.href)} className="text-muted transition-colors hover:text-fg">
                {link.label}
              </a>
            ))}
          </nav>
        ))}
      </div>

      <div className="mx-auto mt-10 flex max-w-[1280px] flex-wrap gap-x-5 gap-y-2 border-t border-[rgb(var(--c-line)/0.07)] pt-6 text-[13px] text-faint">
        <span>© {new Date().getFullYear()} Nexora Finance</span>
        <span>Testnets only. Arc Testnet is the primary deployment.</span>
        <a href="mailto:nexora.protocol@gmail.com" className="hover:text-fg">nexora.protocol@gmail.com</a>
      </div>
    </footer>
  );
}
