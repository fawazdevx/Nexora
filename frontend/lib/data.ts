import {
  BarChart3,
  ArrowRightLeft,
  Bell,
  BookOpen,
  Bot,
  Brain,
  BriefcaseBusiness,
  Coins,
  Home,
  KeyRound,
  Landmark,
  LineChart,
  Network,
  PlayCircle,
  RadioTower,
  ShieldCheck,
  UserCog,
  UsersRound,
  Zap
} from "lucide-react";
import type {LucideIcon} from "lucide-react";

/** Service listing is handled by the Nexora team; there is no self-serve publish flow. */
export const listServiceContactHref = "mailto:nexora.protocol@gmail.com?subject=List%20a%20service%20on%20Nexora";

export type NavLeaf = {href: string; label: string; icon: LucideIcon; description: string};
/** `menu` groups appear as header dropdowns; the others are reached from pages and the ⌘K palette. */
export type NavGroup = {label: string; items: NavLeaf[]; menu?: boolean};

export const homeItem: NavLeaf = {href: "/home", label: "Overview", icon: Home, description: "Today's spend, approvals and payments"};

/** Top-level links shown directly in the header, after Overview. */
export const primaryNav: NavLeaf[] = [
  {href: "/agents", label: "Agents", icon: Bot, description: "Agent wallets, limits and approvals"},
  {href: "/payments", label: "Payments", icon: Coins, description: "Paid and received, with receipts"}
];

export const navGroups: NavGroup[] = [
  {
    label: "Money",
    menu: true,
    items: [
      {href: "/swap", label: "Swap", icon: ArrowRightLeft, description: "Compare Arc routes and swap USDC"},
      {href: "/earn", label: "Save / Earn", icon: Zap, description: "Route idle USDC into approved vaults"},
      {href: "/gateway", label: "Gateway", icon: Network, description: "One USDC balance across chains"},
      {href: "/escrow", label: "Escrow", icon: BriefcaseBusiness, description: "Hold USDC for work until it is delivered"}
    ]
  },
  {
    label: "Developers",
    menu: true,
    items: [
      {href: "/docs/api", label: "API docs", icon: BookOpen, description: "SDK and x402 reference"},
      {href: "/x402/playground", label: "x402 playground", icon: RadioTower, description: "Sign and settle a test payment"},
      {href: "/developer", label: "Developer console", icon: UserCog, description: "Your paid endpoints and revenue"},
      {href: "/builders", label: "Builders", icon: UsersRound, description: "Who is building on Nexora"},
      {href: "/stats", label: "Nexora in numbers", icon: BarChart3, description: "Agents, volume and builders across Nexora"}
    ]
  },
  {
    label: "Account",
    menu: true,
    items: [
      {href: "/settings?tab=notifications", label: "Notifications", icon: Bell, description: "Where and when to alert you"},
      {href: "/settings?tab=identity", label: "Identity", icon: KeyRound, description: "Your Arc name"},
      {href: "/settings?tab=reputation", label: "Reputation", icon: ShieldCheck, description: "Your operator score"},
      {href: "/settings?tab=platform", label: "Revenue", icon: Landmark, description: "Treasury fees against gross volume"},
      {href: "/settings?tab=platform#deploy-title", label: "Deployments", icon: Network, description: "Contract deployment status"}
    ]
  },
  {
    // Not a menu: lets search find the Payments view.
    label: "Payment views",
    items: [
      {href: "/payments?view=memory", label: "Spend by service", icon: Brain, description: "What your agents bought, and why"},
    ]
  },
  {
    label: "Agent tools",
    items: [
      {href: "/automation", label: "Automation", icon: PlayCircle, description: "Rules that notify you or pause an agent"},
      {href: "/perps", label: "Agent perps", icon: LineChart, description: "Policy-controlled trading on Extended"}
    ]
  }
];

/** Flat list (Home first) for the command palette and breadcrumb lookups. */
export const allNavItems: NavLeaf[] = [homeItem, ...primaryNav, ...navGroups.flatMap((group) => group.items)];

export function isNavActive(pathname: string, rawHref: string) {
  const href = rawHref.split(/[?#]/)[0];
  // A link to one view of a page (like /payments?view=memory) is only current on that view.
  const view = rawHref.match(/[?&]view=([^&#]+)/)?.[1];
  if (view && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") !== view) return false;
  if (href === "/home") return pathname === "/home" || pathname === "/app" || pathname === "/";
  return pathname === href || (href !== "/" && pathname.startsWith(`${href}/`));
}

/** Resolve the active group + leaf for a pathname, for breadcrumb context. */
export function findNav(pathname: string): {group: string | null; item: NavLeaf} | null {
  for (const item of primaryNav) {
    if (isNavActive(pathname, item.href)) return {group: null, item};
  }
  for (const group of navGroups) {
    for (const item of group.items) {
      if (isNavActive(pathname, item.href)) return {group: group.label, item};
    }
  }
  if (pathname === "/home" || pathname === "/app" || pathname === "/") return {group: null, item: homeItem};
  return null;
}
