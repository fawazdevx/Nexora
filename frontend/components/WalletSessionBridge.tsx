import {useEffect} from "react";
import {useAccount, useSignMessage} from "wagmi";
import {setSessionSigner} from "@/lib/auth-session";

/**
 * Connects the wallet to the shared API session. It never prompts on its own:
 * the wallet is asked to sign only when an operator route requires a session.
 */
export function WalletSessionBridge() {
  const {address, isConnected} = useAccount();
  const {signMessageAsync} = useSignMessage();

  useEffect(() => {
    if (!isConnected || !address) {
      setSessionSigner(null);
      return;
    }
    setSessionSigner({address, signMessage: (message) => signMessageAsync({message})});
    return () => setSessionSigner(null);
  }, [address, isConnected, signMessageAsync]);

  return null;
}
