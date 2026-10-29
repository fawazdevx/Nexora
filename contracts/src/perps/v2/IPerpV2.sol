// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IPerpV2MarketRegistry {
    struct MarketConfig {
        bool listed;
        bool enabled;
        bool reduceOnly;
        uint32 maxLeverageBps;
        uint16 initialMarginBps;
        uint16 maintenanceMarginBps;
        uint16 tradeFeeBps;
        uint16 liquidationPenaltyBps;
        uint64 maxOrderAgeSeconds;
        uint32 oracleHeartbeatSeconds;
        uint16 oracleDeviationBps;
        uint16 maxExecutionDeviationBps;
        uint128 maxPositionNotionalUsdc;
        uint128 maxOpenInterestUsdc;
        // Funding parameters (appended so existing prefix decoders keep working):
        uint64 fundingIntervalSeconds; // minimum seconds between funding pokes / accrual period
        uint64 twapWindowSeconds; // TWAP window used for the mark/index premium (<= interval)
        uint64 fundingRateCapWad; // per-interval clamp on the funding rate, WAD (<= 1e16 hard cap)
    }

    function getMarket(bytes32 marketId) external view returns (MarketConfig memory);
}

interface IPerpV2Oracle {
    function getPrice(bytes32 marketId) external view returns (uint128 price, uint64 observedAt);
    function getPriceUnchecked(bytes32 marketId) external view returns (uint128 price, uint64 observedAt);
    function getIndexPrice(bytes32 marketId) external view returns (uint128 price, uint64 observedAt);
    function markCumulativeNow(bytes32 marketId) external view returns (uint256 cumulative, uint64 asOf);
    function indexCumulativeNow(bytes32 marketId) external view returns (uint256 cumulative, uint64 asOf);
}

interface IPerpV2FillExecutor {
    function settleMatchedFill(
        address traderA,
        address traderB,
        bytes32 marketId,
        bool aIsBuy,
        uint128 quantity,
        uint128 executionPrice,
        uint16 tradeFeeBps,
        bool marketReduceOnly,
        bool aReduceOnly,
        bool bReduceOnly
    ) external;

    function settleLiquidationFill(
        address liquidatee,
        address liquidator,
        bytes32 marketId,
        bool liquidatorIsBuy,
        uint128 quantity,
        uint128 executionPrice,
        uint16 tradeFeeBps,
        uint16 liquidationPenaltyBps,
        bool liquidatorReduceOnly
    ) external;
}
