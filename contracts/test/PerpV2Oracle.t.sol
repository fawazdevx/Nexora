// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IPerpV2MarketRegistry} from "../src/perps/v2/IPerpV2.sol";
import {PerpV2MarketRegistry} from "../src/perps/v2/PerpV2MarketRegistry.sol";
import {PerpV2Oracle} from "../src/perps/v2/PerpV2Oracle.sol";

interface VmPerpOracle {
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
    function expectRevert(bytes4 selector) external;
    function expectRevert() external;
}

contract PerpV2OracleTest {
    VmPerpOracle private constant vm = VmPerpOracle(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant BTC = keccak256("BTC/USD");
    bytes32 private constant SOURCE_HASH = keccak256("binance+coinbase:btc-usd");
    address private constant REPORTER = address(0xBEEF);

    PerpV2MarketRegistry private registry;
    PerpV2Oracle private oracle;

    function setUp() external {
        vm.warp(1_000_000);
        registry = new PerpV2MarketRegistry(address(this), address(0xC0FFEE));
        oracle = new PerpV2Oracle(address(this), REPORTER, address(registry));
        registry.configureMarket(
            BTC,
            IPerpV2MarketRegistry.MarketConfig({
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
            })
        );
    }

    function testAuthorizedFreshReportIsReadable() external {
        uint64 nowTs = uint64(block.timestamp);
        vm.prank(REPORTER);
        oracle.setPrice(BTC, 100_000e8, nowTs, SOURCE_HASH);
        (uint128 price, uint64 observedAt) = oracle.getPrice(BTC);
        require(price == 100_000e8 && observedAt == nowTs, "REPORT");
        PerpV2Oracle.PriceReport memory report = oracle.getReport(BTC);
        require(report.sourceSetHash == SOURCE_HASH, "SOURCE_HASH");
    }

    function testRejectsUnauthorizedFutureStaleAndNonMonotonicReports() external {
        uint64 nowTs = uint64(block.timestamp);
        vm.expectRevert(PerpV2Oracle.Unauthorized.selector);
        oracle.setPrice(BTC, 100_000e8, nowTs, SOURCE_HASH);

        vm.expectRevert(PerpV2Oracle.FutureObservation.selector);
        vm.prank(REPORTER);
        oracle.setPrice(BTC, 100_000e8, nowTs + 1, SOURCE_HASH);

        vm.expectRevert(PerpV2Oracle.StaleObservation.selector);
        vm.prank(REPORTER);
        oracle.setPrice(BTC, 100_000e8, nowTs - 91, SOURCE_HASH);

        vm.prank(REPORTER);
        oracle.setPrice(BTC, 100_000e8, nowTs, SOURCE_HASH);
        vm.expectRevert(PerpV2Oracle.NonMonotonicObservation.selector);
        vm.prank(REPORTER);
        oracle.setPrice(BTC, 100_001e8, nowTs, SOURCE_HASH);
    }

    function testDeviationBoundAndReadFreshness() external {
        uint64 nowTs = uint64(block.timestamp);
        vm.prank(REPORTER);
        oracle.setPrice(BTC, 100_000e8, nowTs, SOURCE_HASH);
        vm.warp(uint256(nowTs) + 1);
        vm.expectRevert(PerpV2Oracle.PriceDeviationExceeded.selector);
        vm.prank(REPORTER);
        oracle.setPrice(BTC, 121_000e8, nowTs + 1, SOURCE_HASH);

        vm.warp(uint256(nowTs) + 92);
        vm.expectRevert();
        oracle.getPrice(BTC);
    }
}
