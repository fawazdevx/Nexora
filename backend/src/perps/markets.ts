import {keccak256, stringToHex, type Hex} from "viem";

export type PerpMarket = {
  id: Hex;
  symbol: string;
  binanceSymbol: string;
  maxLeverage: number;
};

export const perpMarkets: PerpMarket[] = [
  {id: keccak256(stringToHex("BTC/USD")), symbol: "BTC/USD", binanceSymbol: "BTCUSDT", maxLeverage: 10},
  {id: keccak256(stringToHex("ETH/USD")), symbol: "ETH/USD", binanceSymbol: "ETHUSDT", maxLeverage: 5},
  {id: keccak256(stringToHex("SOL/USD")), symbol: "SOL/USD", binanceSymbol: "SOLUSDT", maxLeverage: 2}
];
