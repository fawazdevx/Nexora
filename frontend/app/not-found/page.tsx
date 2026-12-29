import {ArrowLeft, Home} from "lucide-react";
import {homeItem, navGroups, primaryNav, type NavLeaf} from "@/lib/data";
import {navigateTo} from "@/lib/router";

const pages: NavLeaf[] = [homeItem, ...primaryNav, ...navGroups.flatMap((group) => group.items)];

function go(event: React.MouseEvent<HTMLAnchorElement>, href: string) {
  event.preventDefault();
  navigateTo(href);
}

function editDistance(a: string, b: string) {
  const row = Array.from({length: b.length + 1}, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

/** The real page the visitor most likely meant, or null when nothing is close. */
export function closestPage(pathname: string): NavLeaf | null {
  const path = pathname.toLowerCase();
  // A deeper path under a real page (/agents/abc) or a parent of one (/settings).
  const parent = pages.find((page) => path.startsWith(`${page.href}/`));
  if (parent) return parent;
  const child = pages.find((page) => page.href.startsWith(`${path}/`));
  if (child) return child;

  let best: {page: NavLeaf; distance: number} | null = null;
  for (const page of pages) {
    const distance = editDistance(path, page.href);
    if (!best || distance < best.distance) best = {page, distance};
  }
  if (!best) return null;
  const allowed = Math.max(2, Math.floor(best.page.href.length * 0.34));
  return best.distance <= allowed ? best.page : null;
}

export default function NotFoundPage({pathname}: {pathname: string}) {
  const suggestion = closestPage(pathname);
  const canGoBack = typeof window !== "undefined" && window.history.length > 1;

  return (
    <div className="max-w-5xl">
      <h1 className="page-title">Page not found</h1>
      <p className="muted-copy mt-4">Nexora has no page at this address. Check the link, or pick a page below.</p>

      <div className="mt-8 overflow-hidden rounded-lg border border-white/[0.1] bg-black/30 font-mono text-sm" aria-label="Requested address">
        <div className="flex items-start gap-3 px-4 py-3">
          <span className="w-5 shrink-0 select-none text-amber" aria-hidden="true">✕</span>
          <span className="min-w-0 break-all text-slate-200">{pathname}</span>
          <span className="ml-auto shrink-0 pl-3 text-xs text-amber">no page</span>
        </div>
        {suggestion ? (
          <div className="flex items-start gap-3 border-t border-white/[0.07] bg-mint/[0.04] px-4 py-3">
            <span className="w-5 shrink-0 select-none text-mint" aria-hidden="true">✓</span>
            <a href={suggestion.href} onClick={(event) => go(event, suggestion.href)} className="min-w-0 break-all text-mint underline-offset-4 hover:underline">
              {suggestion.href}
            </a>
            <span className="ml-auto shrink-0 pl-3 font-sans text-xs text-slate-400">{suggestion.label}</span>
          </div>
        ) : null}
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        {suggestion ? (
          <a href={suggestion.href} onClick={(event) => go(event, suggestion.href)} className="action-button">
            <suggestion.icon size={16} aria-hidden="true" />
            Go to {suggestion.label}
          </a>
        ) : null}
        <a href="/home" onClick={(event) => go(event, "/home")} className={suggestion ? "secondary-button" : "action-button"}>
          <Home size={16} aria-hidden="true" />
          Go to dashboard
        </a>
        {canGoBack ? (
          <button type="button" onClick={() => window.history.back()} className="secondary-button">
            <ArrowLeft size={16} aria-hidden="true" />
            Go back
          </button>
        ) : null}
      </div>

      <section className="mt-14 border-t border-white/[0.08] pt-8" aria-labelledby="all-pages">
        <h2 id="all-pages" className="text-lg font-semibold text-white">All pages</h2>
        <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-7 lg:grid-cols-5">
          {[{label: "Main", items: [homeItem, ...primaryNav]}, ...navGroups].map((group) => (
            <nav key={group.label} aria-label={group.label}>
              <p className="text-[13px] font-medium text-slate-400">{group.label}</p>
              <ul className="mt-2.5 grid gap-1">
                {group.items.map((item) => (
                  <li key={item.href}>
                    <a
                      href={item.href}
                      onClick={(event) => go(event, item.href)}
                      className="group -mx-2 flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[15px] text-slate-300 transition-colors hover:bg-white/[0.04] hover:text-white"
                    >
                      <item.icon size={15} aria-hidden="true" className="shrink-0 text-slate-500 transition-colors group-hover:text-orchid" />
                      {item.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </section>
    </div>
  );
}
