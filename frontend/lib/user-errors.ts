/**
 * Convert wallet, RPC, viem, and facilitator failures into concise messages
 * suitable for end users. Full provider errors must stay in developer logs;
 * they often contain ABI internals, library versions, or RPC payloads.
 */
export function userFacingPaymentError(error: unknown, fallback = "The request could not be completed.") {
  const message = error instanceof Error ? error.message : String(error ?? "");

  if (/user rejected|rejected the request|denied transaction|code.?4001/i.test(message)) {
    return "Transaction cancelled in your wallet. No transaction was submitted.";
  }
  if (/FeeExceedsMax|0x5ff85e3f/i.test(message)) {
    return "The settlement fee changed before submission. Refresh the payment requirements and try again.";
  }
  if (/Expected bytes32, got bytes20|AbiEncoding|invalid.*bytes(20|32)/i.test(message)) {
    return "Nexora could not prepare this payment because an authorization value was malformed. Refresh and try again.";
  }
  if (/insufficient funds|exceeds balance|not enough.*(gas|funds|balance)/i.test(message)) {
    return "This wallet does not have enough balance to cover the transaction and network fee.";
  }
  if (/allowance|approve|transfer amount exceeds allowance/i.test(message)) {
    return "The token approval is missing or too small. Approve the payment token and try again.";
  }
  if (/chain mismatch|wrong chain|switch.*network|current chain/i.test(message)) {
    return "The wallet is connected to the wrong network. Switch to the selected payment network and try again.";
  }
  if (/authorization.*(expired|used)|nonce.*(used|expired)|AlreadySettled/i.test(message)) {
    return "This payment authorization is no longer valid. Create a new authorization and try again.";
  }
  if (/execution reverted|ContractFunctionExecutionError|transaction reverted|call exception/i.test(message)) {
    return "The contract could not complete this request. Check the selected network, balance, approval, and position state.";
  }
  if (/fetch failed|network error|ECONN|ENOTFOUND|timeout|RPC/i.test(message)) {
    return "The network is temporarily unavailable. Try again shortly.";
  }

  // Preserve concise product/validation messages, but suppress technical dumps.
  const technicalDump = /\n|request arguments:|contract call:|details:|raw call arguments:|docs:\s*https?:|version:\s*(viem|wagmi)|\bdata:\s*0x[\da-f]{16,}|\bto:\s*0x[\da-f]{40}|\bat:\s*0x[\da-f]{40}|0x[\da-f]{40,}|https?:\/\//i.test(message);
  if (message && message.length <= 180 && !technicalDump && !/viem@|wagmi@|ethers\.js/i.test(message)) {
    return message;
  }
  return fallback;
}
