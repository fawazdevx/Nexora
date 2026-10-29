import {keccak256, stringToBytes, zeroAddress, type Address} from "viem";

export const ARC_USDC_ADDRESS = "0x3600000000000000000000000000000000000000" as const;

function envAddress(key: string): Address {
  const value = (import.meta.env as unknown as Record<string, string | undefined>)[key];
  return typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value) ? value as Address : zeroAddress;
}

export const PERP_ADDRESSES = {
  USDC: ARC_USDC_ADDRESS,
  CLEARINGHOUSE: envAddress("VITE_PERP_CLEARINGHOUSE_ADDRESS"),
  ORACLE: envAddress("VITE_PERP_ORACLE_ADDRESS"),
  VAULT: envAddress("VITE_PERP_VAULT_ADDRESS"),
  POLICY_REGISTRY: envAddress("VITE_POLICY_REGISTRY_ADDRESS"),
  RECEIPTS: envAddress("VITE_PERP_RECEIPTS_ADDRESS")
} as const;

export function perpsConfigured() {
  return PERP_ADDRESSES.CLEARINGHOUSE !== zeroAddress
    && PERP_ADDRESSES.ORACLE !== zeroAddress
    && PERP_ADDRESSES.VAULT !== zeroAddress
    && PERP_ADDRESSES.POLICY_REGISTRY !== zeroAddress;
}

export type PerpMarket = {
  id: `0x${string}`;
  symbol: string;
  base: string;
  displayName: string;
  maxLeverage: number;
  binanceSymbol: string;
  maintenanceBps: number;
  stalenessSeconds: number;
};

export const PERP_MARKETS: PerpMarket[] = [
  {id: keccak256(stringToBytes("BTC/USD")), symbol: "BTC/USD", base: "BTC", displayName: "Bitcoin", maxLeverage: 10, binanceSymbol: "btcusdt", maintenanceBps: 500, stalenessSeconds: 90},
  {id: keccak256(stringToBytes("ETH/USD")), symbol: "ETH/USD", base: "ETH", displayName: "Ethereum", maxLeverage: 5, binanceSymbol: "ethusdt", maintenanceBps: 500, stalenessSeconds: 90},
  {id: keccak256(stringToBytes("SOL/USD")), symbol: "SOL/USD", base: "SOL", displayName: "Solana", maxLeverage: 2, binanceSymbol: "solusdt", maintenanceBps: 750, stalenessSeconds: 90}
];

export const PERP_ERC20_ABI = [
  {type: "function", name: "balanceOf", stateMutability: "view", inputs: [{name: "account", type: "address"}], outputs: [{type: "uint256"}]},
  {type: "function", name: "allowance", stateMutability: "view", inputs: [{name: "owner", type: "address"}, {name: "spender", type: "address"}], outputs: [{type: "uint256"}]},
  {type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{name: "spender", type: "address"}, {name: "amount", type: "uint256"}], outputs: [{type: "bool"}]}
] as const;

export const PERP_CLEARINGHOUSE_ABI = [
  {type: "function", name: "depositMargin", stateMutability: "nonpayable", inputs: [{name: "amount", type: "uint256"}], outputs: []},
  {type: "function", name: "withdrawMargin", stateMutability: "nonpayable", inputs: [{name: "amount", type: "uint256"}], outputs: []},
  {
    type: "function",
    name: "openMarketPosition",
    stateMutability: "nonpayable",
    inputs: [
      {name: "marketId", type: "bytes32"},
      {name: "isLong", type: "bool"},
      {name: "marginUsdc", type: "uint256"},
      {name: "leverageBps", type: "uint256"},
      {name: "expectedPrice", type: "uint256"},
      {name: "maxSlippageBps", type: "uint256"}
    ],
    outputs: [{type: "uint256"}]
  },
  {type: "function", name: "closePosition", stateMutability: "nonpayable", inputs: [{name: "marketId", type: "bytes32"}], outputs: [{type: "int256"}]},
  {type: "function", name: "marginBalance", stateMutability: "view", inputs: [{name: "trader", type: "address"}], outputs: [{type: "uint256"}]},
  {
    type: "function",
    name: "positions",
    stateMutability: "view",
    inputs: [{name: "trader", type: "address"}, {name: "marketId", type: "bytes32"}],
    outputs: [
      {name: "isOpen", type: "bool"},
      {name: "isLong", type: "bool"},
      {name: "marginUsdc", type: "uint256"},
      {name: "notionalUsdc", type: "uint256"},
      {name: "entryPrice", type: "uint256"},
      {name: "openedAt", type: "uint256"}
    ]
  },
  {type: "function", name: "accountEquity", stateMutability: "view", inputs: [{name: "trader", type: "address"}, {name: "marketId", type: "bytes32"}], outputs: [{type: "int256"}]}
] as const;

export const PERP_ORACLE_ABI = [
  {type: "function", name: "getPriceUnchecked", stateMutability: "view", inputs: [{name: "marketId", type: "bytes32"}], outputs: [{name: "price", type: "uint256"}, {name: "lastUpdated", type: "uint256"}]}
] as const;

export const PERP_VAULT_ABI = [
  {type: "function", name: "deposit", stateMutability: "nonpayable", inputs: [{name: "assets", type: "uint256"}], outputs: [{type: "uint256"}]},
  {type: "function", name: "redeem", stateMutability: "nonpayable", inputs: [{name: "shares", type: "uint256"}], outputs: [{type: "uint256"}]},
  {type: "function", name: "totalAssets", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
  {type: "function", name: "availableAssets", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
  {type: "function", name: "balanceOf", stateMutability: "view", inputs: [{name: "account", type: "address"}], outputs: [{type: "uint256"}]},
  {type: "function", name: "previewRedeem", stateMutability: "view", inputs: [{name: "shares", type: "uint256"}], outputs: [{type: "uint256"}]}
] as const;

export function formatOraclePrice(raw?: bigint) {
  if (!raw) return "$0.00";
  return new Intl.NumberFormat("en-US", {style: "currency", currency: "USD", maximumFractionDigits: 2}).format(Number(raw) / 1e8);
}
