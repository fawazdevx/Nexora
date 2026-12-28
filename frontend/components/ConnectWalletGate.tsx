import {useConnectModal} from "@rainbow-me/rainbowkit";
import {Wallet} from "lucide-react";
import {useAccount} from "wagmi";

/**
 * Shows the wrapped action once a wallet is connected. Until then it renders a working
 * "Connect wallet" button in the same place, instead of a disabled action with no way forward.
 */
export function ConnectWalletGate({
  children,
  className = "action-button",
  label = "Connect wallet"
}: {
  children: React.ReactNode;
  className?: string;
  label?: string;
}) {
  const {isConnected} = useAccount();
  const {openConnectModal} = useConnectModal();

  if (isConnected) return <>{children}</>;

  return (
    <button type="button" className={className} onClick={() => openConnectModal?.()} disabled={!openConnectModal}>
      <Wallet size={16} aria-hidden="true" />
      {label}
    </button>
  );
}
