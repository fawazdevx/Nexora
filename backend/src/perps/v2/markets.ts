import {type Hex} from "viem";
import {keccak256, stringToHex} from "viem/utils";

export type PerpV2Market = {
  id: Hex;
  symbol: string;
  binanceSymbol: string;
  coinbaseProduct: string;
  maxLeverageBps: number;
};

export const perpV2Markets: PerpV2Market[] = [
  {id: keccak256(stringToHex("BTC/USD")), symbol: "BTC/USD", binanceSymbol: "BTCUSDT", coinbaseProduct: "BTC-USD", maxLeverageBps: 20_000},
  {id: keccak256(stringToHex("ETH/USD")), symbol: "ETH/USD", binanceSymbol: "ETHUSDT", coinbaseProduct: "ETH-USD", maxLeverageBps: 20_000},
  {id: keccak256(stringToHex("SOL/USD")), symbol: "SOL/USD", binanceSymbol: "SOLUSDT", coinbaseProduct: "SOL-USD", maxLeverageBps: 20_000}
];
