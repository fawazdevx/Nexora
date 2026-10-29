import {keccak256, stringToHex, zeroAddress, type Address, type Hex} from "viem";

export const PERP_V2_USDC = "0x3600000000000000000000000000000000000000" as Address;

function envAddress(key: string): Address {
  const value = (import.meta.env as unknown as Record<string, string | undefined>)[key];
  return value && /^0x[\da-fA-F]{40}$/.test(value) ? value as Address : zeroAddress;
}

export const PERP_V2_ADDRESSES = {
  marketRegistry: envAddress("VITE_PERP_V2_MARKET_REGISTRY_ADDRESS"),
  oracle: envAddress("VITE_PERP_V2_ORACLE_ADDRESS"),
  collateral: envAddress("VITE_PERP_V2_COLLATERAL_ADDRESS"),
  insuranceFund: envAddress("VITE_PERP_V2_INSURANCE_FUND_ADDRESS"),
  clearinghouse: envAddress("VITE_PERP_V2_CLEARINGHOUSE_ADDRESS"),
  orderSettlement: envAddress("VITE_PERP_V2_ORDER_SETTLEMENT_ADDRESS"),
  liquidationEngine: envAddress("VITE_PERP_V2_LIQUIDATION_ENGINE_ADDRESS")
} as const;

export const PERP_V2_CONFIGURED = Object.values(PERP_V2_ADDRESSES).every((address) => address !== zeroAddress);

export const PERP_V2_MARKETS = [
  {id: keccak256(stringToHex("BTC/USD")), symbol: "BTC/USD", base: "BTC", displayName: "Bitcoin", binanceSymbol: "btcusdt"},
  {id: keccak256(stringToHex("ETH/USD")), symbol: "ETH/USD", base: "ETH", displayName: "Ethereum", binanceSymbol: "ethusdt"},
  {id: keccak256(stringToHex("SOL/USD")), symbol: "SOL/USD", base: "SOL", displayName: "Solana", binanceSymbol: "solusdt"}
] as const;

export const PERP_V2_ORDER_TYPES = {
  Order: [
    {name: "trader", type: "address"},
    {name: "marketId", type: "bytes32"},
    {name: "isBuy", type: "bool"},
    {name: "quantity", type: "uint128"},
    {name: "limitPrice", type: "uint128"},
    {name: "nonce", type: "uint64"},
    {name: "expiry", type: "uint64"},
    {name: "maxFeeBps", type: "uint16"},
    {name: "reduceOnly", type: "bool"}
  ]
} as const;

export type PerpV2Order = {
  trader: Address;
  marketId: Hex;
  isBuy: boolean;
  quantity: bigint;
  limitPrice: bigint;
  nonce: bigint;
  expiry: bigint;
  maxFeeBps: number;
  reduceOnly: boolean;
};

export const PERP_V2_ERC20_ABI = [
  {type: "function", name: "balanceOf", stateMutability: "view", inputs: [{name: "account", type: "address"}], outputs: [{type: "uint256"}]},
  {type: "function", name: "allowance", stateMutability: "view", inputs: [{name: "owner", type: "address"}, {name: "spender", type: "address"}], outputs: [{type: "uint256"}]},
  {type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{name: "spender", type: "address"}, {name: "amount", type: "uint256"}], outputs: [{type: "bool"}]}
] as const;

export const PERP_V2_CLEARINGHOUSE_ABI = [
  {type: "function", name: "depositMargin", stateMutability: "nonpayable", inputs: [{name: "amount", type: "uint256"}], outputs: []},
  {type: "function", name: "withdrawMargin", stateMutability: "nonpayable", inputs: [{name: "amount", type: "uint256"}], outputs: []},
  {type: "function", name: "freeCollateral", stateMutability: "view", inputs: [{name: "trader", type: "address"}], outputs: [{type: "uint256"}]},
  {
    type: "function", name: "positions", stateMutability: "view", inputs: [{name: "trader", type: "address"}, {name: "marketId", type: "bytes32"}],
    outputs: [{name: "quantity", type: "int128"}, {name: "marginUsdc", type: "uint128"}, {name: "entryValueRaw", type: "uint256"}]
  },
  {type: "function", name: "accountEquity", stateMutability: "view", inputs: [{name: "trader", type: "address"}, {name: "marketId", type: "bytes32"}], outputs: [{type: "int256"}]},
  {type: "function", name: "maintenanceRequirement", stateMutability: "view", inputs: [{name: "trader", type: "address"}, {name: "marketId", type: "bytes32"}], outputs: [{type: "uint256"}]}
] as const;

export const PERP_V2_ORACLE_ABI = [
  {type: "function", name: "getPriceUnchecked", stateMutability: "view", inputs: [{name: "marketId", type: "bytes32"}], outputs: [{name: "price", type: "uint128"}, {name: "observedAt", type: "uint64"}]}
] as const;

export const PERP_V2_ORDER_ABI = [
  {
    type: "function", name: "executeMatch", stateMutability: "nonpayable",
    inputs: [
      {name: "orderA", type: "tuple", components: PERP_V2_ORDER_TYPES.Order.map(({name, type}) => ({name, type}))},
      {name: "signatureA", type: "bytes"},
      {name: "orderB", type: "tuple", components: PERP_V2_ORDER_TYPES.Order.map(({name, type}) => ({name, type}))},
      {name: "signatureB", type: "bytes"},
      {name: "quantity", type: "uint128"},
      {name: "executionPrice", type: "uint128"}
    ],
    outputs: []
  },
  {type: "function", name: "cancelNonce", stateMutability: "nonpayable", inputs: [{name: "nonce", type: "uint64"}], outputs: []},
  {type: "function", name: "invalidateNoncesBefore", stateMutability: "nonpayable", inputs: [{name: "minimumNonce", type: "uint64"}], outputs: []},
  {type: "function", name: "filled", stateMutability: "view", inputs: [{name: "orderHash", type: "bytes32"}], outputs: [{type: "uint128"}]},
  {type: "function", name: "cancelledNonce", stateMutability: "view", inputs: [{name: "trader", type: "address"}, {name: "nonce", type: "uint64"}], outputs: [{type: "bool"}]},
  {type: "function", name: "minValidNonce", stateMutability: "view", inputs: [{name: "trader", type: "address"}], outputs: [{type: "uint64"}]}
] as const;

export const PERP_V2_LIQUIDATION_ABI = [
  {
    type: "function", name: "liquidate", stateMutability: "nonpayable",
    inputs: [
      {name: "liquidatee", type: "address"},
      {name: "liquidatorOrder", type: "tuple", components: PERP_V2_ORDER_TYPES.Order.map(({name, type}) => ({name, type}))},
      {name: "liquidatorSignature", type: "bytes"},
      {name: "quantity", type: "uint128"},
      {name: "executionPrice", type: "uint128"}
    ],
    outputs: []
  }
] as const;

export function parsePerpBaseQuantity(value: string) {
  if (!/^\d*(\.\d*)?$/.test(value) || value === "" || value === ".") return 0n;
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > 10) return 0n;
  return BigInt(whole || "0") * 10n ** 10n + BigInt((fraction + "0".repeat(10)).slice(0, 10) || "0");
}

export function parsePerpPrice(value: string) {
  if (!/^\d*(\.\d*)?$/.test(value) || value === "" || value === ".") return 0n;
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > 8) return 0n;
  return BigInt(whole || "0") * 10n ** 8n + BigInt((fraction + "0".repeat(8)).slice(0, 8) || "0");
}

export function serializePerpV2Order(order: PerpV2Order) {
  return {
    ...order,
    quantity: order.quantity.toString(),
    limitPrice: order.limitPrice.toString(),
    nonce: order.nonce.toString(),
    expiry: order.expiry.toString(),
    maxFeeBps: String(order.maxFeeBps)
  };
}
