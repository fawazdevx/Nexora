import {PageHeader} from "@/components/PageHeader";
import {SaveEarnPanel} from "@/components/SaveEarnPanel";

export default function EarnPage() {
  return (
    <div className="space-y-5">
      <PageHeader
        kicker="Nexora Save / Earn"
        title="Save / Earn"
        description="Deposit USDC once. Nexora keeps it in approved Arc vaults, following the profile you pick, and you can withdraw any time."
      />
      <SaveEarnPanel />
    </div>
  );
}
