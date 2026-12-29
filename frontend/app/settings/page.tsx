import {lazy, Suspense, useEffect, useState} from "react";
import {useAccount} from "wagmi";
import {EmbeddedPageContext} from "@/components/PageHeader";
import {PageTitle, Skeleton, Tabs} from "@/components/ui";
import {shortAddress, arcTestnet} from "@/lib/arc";

const NotificationsPage = lazy(() => import("@/app/settings/notifications/page"));
const IdentityPage = lazy(() => import("@/app/identity/page"));
const ReputationPage = lazy(() => import("@/app/reputation/page"));
const RevenuePage = lazy(() => import("@/app/revenue/page"));
const DeploymentsPage = lazy(() => import("@/app/admin/deployments/page"));

export type SettingsTab = "notifications" | "identity" | "reputation" | "platform";
const tabs: SettingsTab[] = ["notifications", "identity", "reputation", "platform"];

function readTab(): SettingsTab {
  const value = new URLSearchParams(window.location.search).get("tab");
  return tabs.includes(value as SettingsTab) ? (value as SettingsTab) : "notifications";
}

/** Settings: alerts, your Arc name, your reputation, and the operator's platform controls. */
export default function SettingsPage() {
  const {address} = useAccount();
  const [tab, setTab] = useState<SettingsTab>(readTab);

  useEffect(() => {
    const onPop = () => setTab(readTab());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function changeTab(next: SettingsTab) {
    setTab(next);
    window.history.replaceState({}, "", `/settings?tab=${next}`);
  }

  return (
    <div>
      <PageTitle title="Settings" sub={address ? `Signed in as ${shortAddress(address)} on ${arcTestnet.name}.` : "Connect your wallet to change your settings."} />
      <div className="mt-6">
        <Tabs
          label="Settings sections"
          value={tab}
          onChange={changeTab}
          tabs={[
            {value: "notifications", label: "Notifications"},
            {value: "identity", label: "Identity"},
            {value: "reputation", label: "Reputation"},
            {value: "platform", label: "Platform"}
          ]}
        />
      </div>
      <div className="mt-8" role="tabpanel" aria-label={tab}>
        <EmbeddedPageContext.Provider value>
          <Suspense fallback={<Skeleton className="h-48 w-full" />}>
            {tab === "notifications" ? <NotificationsPage /> : null}
            {tab === "identity" ? <IdentityPage /> : null}
            {tab === "reputation" ? <ReputationPage /> : null}
            {tab === "platform" ? (
              <div className="space-y-14">
                <section aria-labelledby="revenue-title">
                  <h2 id="revenue-title" className="mb-4 text-[22px] font-semibold tracking-[-0.02em] text-fg">Fees and treasury</h2>
                  <RevenuePage />
                </section>
                <section aria-labelledby="deploy-title">
                  <h2 id="deploy-title" className="mb-4 text-[22px] font-semibold tracking-[-0.02em] text-fg">Deployed contracts</h2>
                  <DeploymentsPage />
                </section>
              </div>
            ) : null}
          </Suspense>
        </EmbeddedPageContext.Provider>
      </div>
    </div>
  );
}
