import {useEffect, useRef, useState} from "react";
import {ThemeToggle} from "@/components/ThemeToggle";
import {createPortal} from "react-dom";
import {ChevronDown, Menu, Settings, X} from "lucide-react";
import {homeItem, isNavActive, navGroups, primaryNav, type NavGroup, type NavLeaf} from "@/lib/data";
import {navigateTo} from "@/lib/router";

function go(event: React.MouseEvent<HTMLAnchorElement>, href: string, after?: () => void) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  navigateTo(href);
  after?.();
}

const menuGroups = navGroups.filter((group) => group.menu && group.label !== "Account");
const accountGroup = navGroups.find((group) => group.label === "Account");
const agentTools = navGroups.find((group) => group.label === "Agent tools");

/** Agent tool pages (policies, automation, perps, memory) belong to the Agents area. */
function linkActive(pathname: string, item: NavLeaf) {
  if (isNavActive(pathname, item.href)) return true;
  return item.href === "/agents" && Boolean(agentTools?.items.some((tool) => isNavActive(pathname, tool.href)));
}

function groupActive(pathname: string, group: NavGroup) {
  return group.items.some((item) => isNavActive(pathname, item.href));
}

/** Close an open dropdown on Escape or a click outside it. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) close();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open, close]);
  return ref;
}

function Dropdown({group, pathname, align = "left", trigger}: {
  group: NavGroup;
  pathname: string;
  align?: "left" | "right";
  trigger?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const on = open || groupActive(pathname, group);
  const menuId = `menu-${group.label.toLowerCase()}`;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
        className={`flex h-10 items-center gap-1.5 rounded-[9px] px-3 text-[14px] font-medium transition-colors ${on ? "bg-[rgb(var(--c-violet)/0.18)] text-fg shadow-[inset_0_0_0_1px_rgb(var(--c-violet)/0.35)]" : "text-muted hover:bg-[rgb(var(--c-line)/0.06)] hover:text-fg"}`}
      >
        {trigger ?? group.label}
        <ChevronDown size={13} aria-hidden="true" className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div
          id={menuId}
          className={`absolute top-12 z-40 w-[300px] rounded-[14px] bg-menu p-1.5 shadow-[0_24px_60px_rgba(0,0,0,0.6)] ${align === "right" ? "right-0" : "left-0"}`}
          style={{boxShadow: "inset 0 0 0 1px rgb(var(--c-line) / 0.1), 0 24px 60px rgba(0,0,0,0.6)"}}
        >
          {group.items.map((item) => {
            const current = isNavActive(pathname, item.href);
            return (
              <a
                key={item.href}
                href={item.href}
                aria-current={current ? "page" : undefined}
                onClick={(event) => go(event, item.href, () => setOpen(false))}
                className={`block rounded-[9px] px-3 py-2.5 transition-colors hover:bg-[rgb(var(--c-line)/0.05)] ${current ? "bg-[rgb(var(--c-violet)/0.16)]" : ""}`}
              >
                <span className="block text-[15px] font-medium text-fg">{item.label}</span>
                <span className="block text-[13px] text-muted">{item.description}</span>
              </a>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Desktop navigation: three direct links, then the Money and Developers menus. */
export function HeaderNav({pathname}: {pathname: string}) {
  return (
    <nav aria-label="Main" className="hidden items-center gap-0.5 lg:flex">
      {[homeItem, ...primaryNav].map((item) => {
        const on = linkActive(pathname, item);
        return (
          <a
            key={item.href}
            href={item.href}
            aria-current={on ? "page" : undefined}
            onClick={(event) => go(event, item.href)}
            className={`flex h-10 items-center rounded-[9px] px-3 text-[14px] font-medium transition-colors ${on ? "bg-[rgb(var(--c-violet)/0.18)] text-fg shadow-[inset_0_0_0_1px_rgb(var(--c-violet)/0.35)]" : "text-muted hover:bg-[rgb(var(--c-line)/0.06)] hover:text-fg"}`}
          >
            {item.label}
          </a>
        );
      })}
      {menuGroups.map((group) => (
        <Dropdown key={group.label} group={group} pathname={pathname} />
      ))}
    </nav>
  );
}

/** Account settings menu, shown beside the wallet button on desktop. */
export function AccountMenu({pathname}: {pathname: string}) {
  if (!accountGroup) return null;
  return (
    <div className="hidden lg:block">
      <Dropdown
        group={accountGroup}
        pathname={pathname}
        align="right"
        trigger={<><Settings size={15} aria-hidden="true" /><span className="sr-only">Account settings</span></>}
      />
    </div>
  );
}

/** Phone and tablet navigation: a full-screen sheet with every area. */
export function MobileNav({pathname}: {pathname: string}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const sections: {title: string | null; items: NavLeaf[]}[] = [
    {title: null, items: [homeItem, ...primaryNav]},
    ...navGroups.filter((group) => group.menu).map((group) => ({title: group.label, items: group.items}))
  ];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open menu"
        aria-expanded={open}
        className="secondary-button min-h-11 w-11 px-0 lg:hidden"
      >
        <Menu size={18} aria-hidden="true" />
      </button>
      {open
        ? createPortal(
          <div role="dialog" aria-modal="true" aria-label="Menu" className="fixed inset-0 z-[70] overflow-y-auto bg-ground lg:hidden">
            <div className="flex items-center px-4 py-3">
              <span className="text-[17px] font-semibold tracking-[-0.02em] text-fg">Menu</span>
              <ThemeToggle className="ml-auto mr-2" />
              <button type="button" onClick={() => setOpen(false)} aria-label="Close menu" className="secondary-button min-h-11 w-11 px-0">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="space-y-6 px-4 pb-10 pt-2">
              {sections.map((section) => (
                <nav key={section.title ?? "main"} aria-label={section.title ?? "Main"}>
                  {section.title ? <p className="mb-1 text-[13px] font-medium text-faint">{section.title}</p> : null}
                  <ul>
                    {section.items.map((item) => {
                      const on = linkActive(pathname, item);
                      return (
                        <li key={item.href}>
                          <a
                            href={item.href}
                            aria-current={on ? "page" : undefined}
                            onClick={(event) => go(event, item.href, () => setOpen(false))}
                            className={`-mx-3 flex min-h-11 items-center rounded-[10px] px-3 text-[16px] ${on ? "bg-[rgb(var(--c-violet)/0.16)] font-medium text-fg" : "text-soft"}`}
                          >
                            {item.label}
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                </nav>
              ))}
            </div>
          </div>,
          document.body
        )
        : null}
    </>
  );
}
