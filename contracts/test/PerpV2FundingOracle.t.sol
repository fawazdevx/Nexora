// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IPerpV2MarketRegistry} from "../src/perps/v2/IPerpV2.sol";
import {PerpV2MarketRegistry} from "../src/perps/v2/PerpV2MarketRegistry.sol";
import {PerpV2FundingOracle} from "../src/perps/v2/PerpV2FundingOracle.sol";

interface VmFundingOracle {
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
    function expectRevert(bytes4 selector) external;
    function expectRevert() external;
}

contract PerpV2FundingOracleTest {
    VmFundingOracle private constant vm = VmFundingOracle(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant BTC = keccak256("BTC/USD");
    bytes32 private constant SOURCE_HASH = keccak256("mark+index:btc-usd");
    address private constant REPORTER = address(0xBEEF);

    PerpV2MarketRegistry private registry;
    PerpV2FundingOracle private oracle;

    function setUp() external {
        vm.warp(1_000_000);
        registry = new PerpV2MarketRegistry(address(this), address(0xC0FFEE));
        oracle = new PerpV2FundingOracle(address(this), REPORTER, address(registry));
        registry.configureMarket(BTC, _config());
    }

    function _config() private pure returns (IPerpV2MarketRegistry.MarketConfig memory) {
        return IPerpV2MarketRegistry.MarketConfig({
            listed: true,
            enabled: true,
            reduceOnly: false,
            maxLeverageBps: 20_000,
            initialMarginBps: 5_000,
            maintenanceMarginBps: 2_500,
            tradeFeeBps: 10,
            liquidationPenaltyBps: 100,
            maxOrderAgeSeconds: 1 days,
            oracleHeartbeatSeconds: 90,
            oracleDeviationBps: 2_000,
            maxExecutionDeviationBps: 500,
            maxPositionNotionalUsdc: 10_000e6,
            maxOpenInterestUsdc: 50_000e6,
            fundingIntervalSeconds: 8 hours,
            twapWindowSeconds: 8 hours,
            fundingRateCapWad: 5e14
        });
    }

    function testMarkAndIndexAreReadableAndSeparate() external {
        uint64 nowTs = uint64(block.timestamp);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_100e8, 100_000e8, nowTs, SOURCE_HASH);
        (uint128 mark,) = oracle.getPrice(BTC);
        (uint128 index,) = oracle.getIndexPrice(BTC);
        require(mark == 100_100e8, "MARK");
        require(index == 100_000e8, "INDEX");
        (uint128 uncheckedMark,) = oracle.getPriceUnchecked(BTC);
        require(uncheckedMark == 100_100e8, "UNCHECKED_MARK");
    }

    function testRejectsUnauthorizedFutureStaleAndNonMonotonicReports() external {
        uint64 nowTs = uint64(block.timestamp);
        vm.expectRevert(PerpV2FundingOracle.Unauthorized.selector);
        oracle.setPrices(BTC, 100_000e8, 100_000e8, nowTs, SOURCE_HASH);

        vm.expectRevert(PerpV2FundingOracle.FutureObservation.selector);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_000e8, 100_000e8, nowTs + 1, SOURCE_HASH);

        vm.expectRevert(PerpV2FundingOracle.StaleObservation.selector);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_000e8, 100_000e8, nowTs - 91, SOURCE_HASH);

        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_000e8, 100_000e8, nowTs, SOURCE_HASH);
        vm.expectRevert(PerpV2FundingOracle.NonMonotonicObservation.selector);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_001e8, 100_001e8, nowTs, SOURCE_HASH);
    }

    function testDeviationBoundAppliesToEitherLeg() external {
        uint64 nowTs = uint64(block.timestamp);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_000e8, 100_000e8, nowTs, SOURCE_HASH);
        vm.warp(uint256(nowTs) + 1);
        // Index leg jumps > 20%: the whole update reverts.
        vm.expectRevert(PerpV2FundingOracle.PriceDeviationExceeded.selector);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_100e8, 130_000e8, nowTs + 1, SOURCE_HASH);
    }

    function testStaleReadsRevertAfterHeartbeat() external {
        uint64 nowTs = uint64(block.timestamp);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_000e8, 100_000e8, nowTs, SOURCE_HASH);
        vm.warp(uint256(nowTs) + 92);
        vm.expectRevert();
        oracle.getPrice(BTC);
        vm.expectRevert();
        oracle.getIndexPrice(BTC);
    }

    function testLiveExtrapolationFromSingleReport() external {
        uint64 t0 = uint64(block.timestamp);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_000e8, 100_000e8, t0, SOURCE_HASH);
        vm.warp(uint256(t0) + 40);
        (uint256 cumulative, uint64 asOf) = oracle.markCumulativeNow(BTC);
        // Seeded update stores cumulative 0; live value integrates the current price forward.
        require(cumulative == uint256(100_000e8) * 40, "LIVE_EXTRAPOLATION");
        require(asOf == t0 + 40, "AS_OF");
    }

    function testTwoSegmentCumulativeIsTimeWeighted() external {
        uint64 t0 = uint64(block.timestamp);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 100_000e8, 100_000e8, t0, SOURCE_HASH);
        vm.warp(uint256(t0) + 10);
        vm.prank(REPORTER);
        oracle.setPrices(BTC, 110_000e8, 110_000e8, t0 + 10, SOURCE_HASH);
        vm.warp(uint256(t0) + 30);
        (uint256 cumulative,) = oracle.markCumulativeNow(BTC);
        // 100k for 10s + 110k for 20s = (1,000,000 + 2,200,000) * 1e8 = 3,200,000e8.
        require(cumulative == uint256(3_200_000e8), "CUMULATIVE");
        // TWAP over the 30s window recovers the time-weighted average.
        require(cumulative / 30 == uint256(3_200_000e8) / 30, "TWAP_WINDOW");
        // A constant-price sub-window returns exactly that price as its TWAP.
        (uint256 cumAt10,) = _cumulativeAt(t0 + 10);
        require((cumulative - cumAt10) / 20 == uint256(110_000e8), "CONSTANT_SEGMENT_TWAP");
    }

    // Reads the stored cumulative as of a snapshot time by re-deriving from the series.
    function _cumulativeAt(uint64 at) private view returns (uint256, uint64) {
        PerpV2FundingOracle.Series memory series = oracle.getMarkSeries(BTC);
        if (series.snapshotAt == 0 || at < series.snapshotAt) return (series.cumulative, at);
        return (series.cumulative + uint256(series.price) * (at - series.snapshotAt), at);
    }
}
