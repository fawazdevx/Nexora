import {ConnectButton} from "@rainbow-me/rainbowkit";
import {CheckCircle2, Wallet} from "lucide-react";
import {ArcNameLabel} from "@/components/ArcNameLabel";
import {shortAddress} from "@/lib/arc";

export function WalletConnect() {
  return (
    <ConnectButton.Custom>
      {({account, chain, mounted, openAccountModal, openChainModal, openConnectModal}) => {
        const ready = mounted;
        const connected = ready && account && chain;

        if (!connected) {
          return (
            <button type="button" onClick={openConnectModal} className="action-button min-h-10 whitespace-nowrap px-3 text-[14px] sm:px-4">
              <Wallet size={16} />
              <span className="sm:hidden">Connect</span>
              <span className="hidden sm:inline">Connect wallet</span>
            </button>
          );
        }

        if (chain.unsupported) {
          return (
            <button type="button" onClick={openChainModal} className="danger-button min-h-11 whitespace-nowrap px-3 text-[15px] sm:px-4">
              Switch to Arc
            </button>
          );
        }

        return (
          <div className="flex h-10 min-w-0 flex-nowrap items-center justify-end overflow-hidden rounded-[10px]" style={{boxShadow: "inset 0 0 0 1px rgb(var(--c-line) / 0.1)"}}>
            <button
              type="button"
              onClick={openChainModal}
              className="hidden items-center gap-2 self-stretch whitespace-nowrap px-3 text-[14px] font-medium text-muted transition-colors hover:bg-[rgb(var(--c-line)/0.05)] hover:text-fg sm:inline-flex"
              aria-label="Switch network"
            >
              {chain.hasIcon && chain.iconUrl ? (
                <img src={chain.iconUrl} alt="" className="h-4 w-4 rounded-full" />
              ) : (
                <span className="h-2 w-2 rounded-full bg-mint" />
              )}
              <span className="max-w-[96px] truncate">{chain.name}</span>
            </button>
            <span className="hidden h-5 w-px self-center bg-[rgb(var(--c-line)/0.1)] sm:block" />
            <button
              type="button"
              onClick={openAccountModal}
              className="flex min-w-0 items-center gap-2 self-stretch whitespace-nowrap px-3 text-[14px] font-medium text-fg transition-colors hover:bg-[rgb(var(--c-line)/0.05)]"
            >
              <CheckCircle2 size={16} className="shrink-0 text-mint" />
              <span className="max-w-[112px] truncate sm:max-w-[150px]">
                <ArcNameLabel address={account.address} fallback={account.displayName || shortAddress(account.address)} />
              </span>
            </button>
          </div>
        );
      }}
    </ConnectButton.Custom>
  );
}
