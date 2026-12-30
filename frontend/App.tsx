import {lazy, Suspense, useEffect, useMemo, useState} from "react";
import LandingPage from "@/app/landing/page";
import {currentPath, NAVIGATE_EVENT, readNavigationPath} from "@/lib/router";
import MaintenancePage from "@/app/maintenance/page";

const HomePage = lazy(() => import("@/app/page"));
const AgentsPage = lazy(() => import("@/app/agents/page"));
const AgentPage = lazy(() => import("@/app/agents/agent/page"));
const AutomationPage = lazy(() => import("@/app/automation/page"));
const EarnPage = lazy(() => import("@/app/earn/page"));
const SwapPage = lazy(() => import("@/app/swap/page"));
const ApiDocsPage = lazy(() => import("@/app/docs/api/page"));
const BuildersPage = lazy(() => import("@/app/builders/page"));
const StatsPage = lazy(() => import("@/app/stats/page"));
const X402PlaygroundPage = lazy(() => import("@/app/x402/playground/page"));
const DeveloperDashboardPage = lazy(() => import("@/app/developer/page"));
const RevenuePage = lazy(() => import("@/app/revenue/page"));
const GatewayPage = lazy(() => import("@/app/gateway/page"));
const DeploymentDashboardPage = lazy(() => import("@/app/admin/deployments/page"));
const EscrowPage = lazy(() => import("@/app/escrow/page"));
const PaymentsPage = lazy(() => import("@/app/payments/page"));
const ReceiptPage = lazy(() => import("@/app/receipts/page"));
const IdentityPage = lazy(() => import("@/app/identity/page"));
const ReputationPage = lazy(() => import("@/app/reputation/page"));
const NotificationsSettingsPage = lazy(() => import("@/app/settings/notifications/page"));
const PerpsPage = lazy(() => import("@/app/perps/page"));
const NotFoundPage = lazy(() => import("@/app/not-found/page"));
const SettingsPage = lazy(() => import("@/app/settings/page"));

/** Account pages moved into Settings tabs; old links land on the matching tab. */
const legacyRedirects: Record<string, string> = {
  // Policies moved onto each agent page; spend memory is a Payments view.
  "/settings/policies": "/agents",
  "/memory": "/payments?view=memory",
  "/settings/notifications": "/settings?tab=notifications",
  "/identity": "/settings?tab=identity",
  "/reputation": "/settings?tab=reputation",
  "/revenue": "/settings?tab=platform",
  "/admin/deployments": "/settings?tab=platform"
};

const routes: Record<string, React.ComponentType> = {
  "/": LandingPage,
  "/home": HomePage,
  "/app": HomePage,
  "/agents": AgentsPage,
  "/automation": AutomationPage,
  "/earn": EarnPage,
  "/swap": SwapPage,
  "/builders": BuildersPage,
  "/stats": StatsPage,
  "/docs/api": ApiDocsPage,
  "/x402/playground": X402PlaygroundPage,
  "/developer": DeveloperDashboardPage,
  "/revenue": RevenuePage,
  "/gateway": GatewayPage,
  "/admin/deployments": DeploymentDashboardPage,
  "/escrow": EscrowPage,
  "/payments": PaymentsPage,
  "/identity": IdentityPage,
  "/reputation": ReputationPage,
  "/settings/notifications": NotificationsSettingsPage,
  "/settings": SettingsPage,
  "/perps": PerpsPage,
  "/maintenance": MaintenancePage
};

export default function App() {
  const [pathname, setPathname] = useState(() => currentPath());

  // Links with a #section land on it once the page (loaded on demand) has rendered.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      const target = document.getElementById(id);
      if (target || ++tries > 30) {
        window.clearInterval(timer);
        target?.scrollIntoView({block: "start"});
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [pathname]);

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
    const moved = legacyRedirects[pathname];
    if (moved) {
      window.history.replaceState({}, "", moved + window.location.hash);
      setPathname(moved.split(/[?#]/)[0]);
      return;
    }
    if (pathname === "/app") {
      window.history.replaceState({}, "", "/home");
      setPathname("/home");
    }
    // Old perps paths land on the agent-first Extended control page.
    if (pathname === "/perps/risk" || pathname === "/perps/v2") {
      window.history.replaceState({}, "", "/perps");
      setPathname("/perps");
    }
  }, [pathname]);

  const Page = useMemo(() => (legacyRedirects[pathname] ? RouteFallback : routes[pathname] ?? null), [pathname]);

  const receiptMatch = pathname.match(/^\/receipts\/([^/]+)$/);
  const agentMatch = pathname.match(/^\/agents\/([^/]+)$/);
  const content = Page
    ? <Page />
    : receiptMatch
      ? <ReceiptPage receiptId={decodeURIComponent(receiptMatch[1])} />
      : agentMatch
        ? <AgentPage key={agentMatch[1]} agentId={decodeURIComponent(agentMatch[1])} />
        : <NotFoundPage pathname={pathname} />;

  return <Suspense fallback={<RouteFallback />}>{content}</Suspense>;
}

/** Shown while a route's code loads; sized like a page header so the layout does not jump. */
function RouteFallback() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading page">
      <div className="shimmer h-4 w-32 rounded" />
      <div className="shimmer h-12 w-2/3 max-w-xl rounded-md" />
      <div className="shimmer h-24 w-full rounded-lg" />
    </div>
  );
}
