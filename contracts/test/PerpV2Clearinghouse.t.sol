// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../src/interfaces/IERC20.sol";
import {IPerpV2MarketRegistry} from "../src/perps/v2/IPerpV2.sol";
import {PerpV2MarketRegistry} from "../src/perps/v2/PerpV2MarketRegistry.sol";
import {PerpV2Oracle} from "../src/perps/v2/PerpV2Oracle.sol";
import {PerpV2Collateral} from "../src/perps/v2/PerpV2Collateral.sol";
import {PerpV2InsuranceFund} from "../src/perps/v2/PerpV2InsuranceFund.sol";
import {PerpV2Clearinghouse} from "../src/perps/v2/PerpV2Clearinghouse.sol";
import {PerpV2OrderSettlement} from "../src/perps/v2/PerpV2OrderSettlement.sol";
import {PerpV2LiquidationEngine} from "../src/perps/v2/PerpV2LiquidationEngine.sol";
import {PerpV2Math} from "../src/perps/v2/PerpV2Math.sol";

contract PerpV2MockUsdc is IERC20 {
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external override returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external override returns (bool) {
        require(balanceOf[msg.sender] >= amount, "BALANCE");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external override returns (bool) {
        require(balanceOf[from] >= amount, "BALANCE");
        require(allowance[from][msg.sender] >= amount, "ALLOWANCE");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

    interface VmPerpV2Clearing {
        function addr(uint256 privateKey) external returns (address);
        function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
        function expectRevert(bytes4 selector) external;
        function prank(address sender) external;
        function warp(uint256 timestamp) external;
    }

    contract PerpV2ClearinghouseTest {
        VmPerpV2Clearing private constant vm = VmPerpV2Clearing(
            address(uint160(uint256(keccak256("hevm cheat code"))))
        );
        uint256 private constant LONG_KEY = 0xA11CE;
        uint256 private constant SHORT_KEY = 0xB0B;
        uint256 private constant LIQUIDATOR_KEY = 0xCAFE;
        uint256 private constant DEPOSIT = 60_000e6;
        uint128 private constant BTC_PRICE = 100_000e8;
        uint128 private constant BTC_QUANTITY = 1e10;
        bytes32 private constant BTC = keccak256("BTC/USD");
        bytes32 private constant SOURCE_HASH = keccak256("testnet:binance+coinbase:btc-usd");

        PerpV2MockUsdc private usdc;
        PerpV2MarketRegistry private registry;
        PerpV2Oracle private oracle;
        PerpV2Collateral private collateral;
        PerpV2InsuranceFund private insurance;
        PerpV2Clearinghouse private clearinghouse;
        PerpV2OrderSettlement private settlement;
        PerpV2LiquidationEngine private liquidationEngine;
        address private longTrader;
        address private shortTrader;
        address private liquidator;
        address private constant GUARDIAN = address(0xC0FFEE);
        address private constant TREASURY = address(0xFEE);

        function setUp() external {
            vm.warp(1_000_000);
            longTrader = vm.addr(LONG_KEY);
            shortTrader = vm.addr(SHORT_KEY);
            liquidator = vm.addr(LIQUIDATOR_KEY);
            usdc = new PerpV2MockUsdc();
            registry = new PerpV2MarketRegistry(address(this), GUARDIAN);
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
                    maxPositionNotionalUsdc: 250_000e6,
                    maxOpenInterestUsdc: 500_000e6,
                    fundingIntervalSeconds: 8 hours,
                    twapWindowSeconds: 8 hours,
                    fundingRateCapWad: 5e14
                })
            );
            oracle = new PerpV2Oracle(address(this), address(this), address(registry));
            oracle.setPrice(BTC, BTC_PRICE, uint64(block.timestamp), SOURCE_HASH);
            collateral = new PerpV2Collateral(address(this), address(usdc));
            insurance = new PerpV2InsuranceFund(address(this), address(usdc), address(collateral));
            clearinghouse = new PerpV2Clearinghouse(
                address(this),
                GUARDIAN,
                TREASURY,
                address(registry),
                address(oracle),
                address(collateral),
                address(insurance),
                address(0),
                5_000
            );
            settlement = new PerpV2OrderSettlement(address(registry), address(clearinghouse), address(this));
            liquidationEngine = new PerpV2LiquidationEngine(address(settlement));
            settlement.setLiquidationEngine(address(liquidationEngine));
            collateral.setClearinghouse(address(clearinghouse));
            insurance.setClearinghouse(address(clearinghouse));
            clearinghouse.setSettlement(address(settlement));
            collateral.lockWiring();
            insurance.lockWiring();

            usdc.mint(longTrader, DEPOSIT);
            usdc.mint(shortTrader, DEPOSIT);
            vm.prank(longTrader);
            usdc.approve(address(collateral), type(uint256).max);
            vm.prank(shortTrader);
            usdc.approve(address(collateral), type(uint256).max);
            usdc.mint(liquidator, DEPOSIT);
            vm.prank(liquidator);
            usdc.approve(address(collateral), type(uint256).max);
            vm.prank(longTrader);
            clearinghouse.depositMargin(DEPOSIT);
            vm.prank(shortTrader);
            clearinghouse.depositMargin(DEPOSIT);
        }

        function testMatchedTradeRealizesPnlRoutesFeesAndAllowsWithdrawals() external {
            PerpV2OrderSettlement.Order memory buy = _order(longTrader, true, 1, BTC_PRICE, false);
            PerpV2OrderSettlement.Order memory sell = _order(shortTrader, false, 1, BTC_PRICE, false);
            settlement.executeMatch(buy, _sign(LONG_KEY, buy), sell, _sign(SHORT_KEY, sell), BTC_QUANTITY, BTC_PRICE);

            (int128 longSize, uint128 longMargin, uint256 longEntry) = clearinghouse.positions(longTrader, BTC);
            (int128 shortSize, uint128 shortMargin, uint256 shortEntry) = clearinghouse.positions(shortTrader, BTC);
            require(longSize == int128(BTC_QUANTITY) && shortSize == -int128(BTC_QUANTITY), "OPEN_SIDES");
            require(longMargin == 50_000e6 && shortMargin == 50_000e6, "INITIAL_MARGIN");
            require(longEntry == uint256(BTC_QUANTITY) * BTC_PRICE, "LONG_ENTRY_BASIS");
            require(shortEntry == longEntry, "SHORT_ENTRY_BASIS");
            require(clearinghouse.freeCollateral(longTrader) == 9_900e6, "LONG_FREE_AFTER_OPEN");
            require(clearinghouse.freeCollateral(shortTrader) == 9_900e6, "SHORT_FREE_AFTER_OPEN");
            require(usdc.balanceOf(TREASURY) == 100e6, "OPEN_TREASURY_FEE");
            require(usdc.balanceOf(address(insurance)) == 100e6, "OPEN_INSURANCE_FEE");
            require(clearinghouse.totalTraderCollateral() == 119_800e6, "OPEN_LEDGER");
            _assertCollateralBacksTraderClaims();

            vm.warp(block.timestamp + 2);
            oracle.setPrice(BTC, 110_000e8, uint64(block.timestamp), SOURCE_HASH);

            PerpV2OrderSettlement.Order memory closeLong = _order(longTrader, false, 2, 110_000e8, true);
            PerpV2OrderSettlement.Order memory closeShort = _order(shortTrader, true, 2, 110_000e8, true);
            settlement.executeMatch(
                closeLong, _sign(LONG_KEY, closeLong), closeShort, _sign(SHORT_KEY, closeShort), BTC_QUANTITY, 110_000e8
            );

            (longSize, longMargin,) = clearinghouse.positions(longTrader, BTC);
            (shortSize, shortMargin,) = clearinghouse.positions(shortTrader, BTC);
            require(longSize == 0 && shortSize == 0 && longMargin == 0 && shortMargin == 0, "POSITIONS_CLOSED");
            require(clearinghouse.freeCollateral(longTrader) == 69_790e6, "LONG_REALIZED");
            require(clearinghouse.freeCollateral(shortTrader) == 49_790e6, "SHORT_REALIZED");
            require(clearinghouse.totalTraderCollateral() == 119_580e6, "CLOSE_LEDGER");
            require(clearinghouse.aggregateUnrealizedPnl(BTC) == 0, "AGGREGATE_PNL");
            require(usdc.balanceOf(TREASURY) == 210e6, "TOTAL_TREASURY_FEES");
            require(usdc.balanceOf(address(insurance)) == 210e6, "TOTAL_INSURANCE_FEES");
            _assertCollateralBacksTraderClaims();

            vm.prank(longTrader);
            clearinghouse.withdrawMargin(69_790e6);
            vm.prank(shortTrader);
            clearinghouse.withdrawMargin(49_790e6);
            require(usdc.balanceOf(address(collateral)) == 0, "CUSTODY_NOT_EMPTY");
            require(clearinghouse.totalTraderCollateral() == 0, "WITHDRAW_LEDGER");
            _assertCollateralBacksTraderClaims();
        }

        function testPartialCloseKeepsEqualLongAndShortOpenInterest() external {
            _openOneBtc();
            vm.warp(block.timestamp + 2);
            oracle.setPrice(BTC, 105_000e8, uint64(block.timestamp), SOURCE_HASH);

            PerpV2OrderSettlement.Order memory closeLong = _order(longTrader, false, 3, 105_000e8, true);
            PerpV2OrderSettlement.Order memory closeShort = _order(shortTrader, true, 3, 105_000e8, true);
            settlement.executeMatch(
                closeLong,
                _sign(LONG_KEY, closeLong),
                closeShort,
                _sign(SHORT_KEY, closeShort),
                BTC_QUANTITY / 2,
                105_000e8
            );
            (int128 longSize, uint128 longMargin,) = clearinghouse.positions(longTrader, BTC);
            (int128 shortSize, uint128 shortMargin,) = clearinghouse.positions(shortTrader, BTC);
            require(longSize == int128(BTC_QUANTITY / 2), "LONG_REMAINDER");
            require(shortSize == -int128(BTC_QUANTITY / 2), "SHORT_REMAINDER");
            require(longMargin == 25_000e6 && shortMargin == 25_000e6, "PARTIAL_MARGIN");
            _assertCollateralBacksTraderClaims();
            PerpV2MarketRegistry.MarketConfig memory config = registry.getMarket(BTC);
            require(config.maxOpenInterestUsdc >= 50_000e6, "TEST_CONFIG");
        }

        function testFuzzCollateralRemainsBackedAfterMatchedOpenAndClose(uint16 priceMoveBps) external {
            uint16 boundedMoveBps = uint16(8_000 + (priceMoveBps % 4_001));
            _openOneBtc();
            uint128 exitPrice = uint128(uint256(BTC_PRICE) * boundedMoveBps / 10_000);
            _setOraclePrice(exitPrice);
            _assertCollateralBacksTraderClaims();

            PerpV2OrderSettlement.Order memory closeLong = _order(longTrader, false, 51, exitPrice, true);
            PerpV2OrderSettlement.Order memory closeShort = _order(shortTrader, true, 51, exitPrice, true);
            settlement.executeMatch(
                closeLong, _sign(LONG_KEY, closeLong), closeShort, _sign(SHORT_KEY, closeShort), BTC_QUANTITY, exitPrice
            );
            _assertCollateralBacksTraderClaims();

            (int128 longSize,,) = clearinghouse.positions(longTrader, BTC);
            (int128 shortSize,,) = clearinghouse.positions(shortTrader, BTC);
            require(longSize == 0 && shortSize == 0, "POSITIONS_NOT_CLOSED");
        }

        function testFuzzStatefulAccountingInvariants(bytes32 actionSeed) external {
            _openOneBtc();
            _assertTraderLedgerAndExposure();

            uint128 lowPrice = uint128(uint256(BTC_PRICE) * 9_800 / 10_000);
            uint128 highPrice = uint128(uint256(BTC_PRICE) * 10_200 / 10_000);
            for (uint64 step; step < 32; ++step) {
                uint8 action = uint8(uint256(actionSeed >> (step * 8)));
                if (action == 0) {
                    (uint128 currentPrice,) = oracle.getPrice(BTC);
                    _setOraclePrice(currentPrice == lowPrice ? highPrice : lowPrice);
                } else if (action == 1) {
                    _depositForBoth(500e6);
                } else if (action == 2) {
                    _withdrawForBoth(100e6);
                } else if (action == 3) {
                    _addPositionMarginForBoth(100e6);
                } else if (action == 4) {
                    _removeHealthyPositionMargin();
                } else if (action == 5) {
                    _openSmallMatchedPosition(step);
                } else if (action == 6) {
                    _closeSmallMatchedPosition(step);
                } else {
                    _closeAllMatchedPosition(step);
                }
                _assertTraderLedgerAndExposure();
                _assertCollateralBacksTraderClaims();
            }
        }

        function testRejectsUnbackedOpeningAndRollsBackOrderFill() external {
            PerpV2OrderSettlement.Order memory buy = _order(longTrader, true, 4, BTC_PRICE, false);
            PerpV2OrderSettlement.Order memory sell = _order(shortTrader, false, 4, BTC_PRICE, false);
            // Reduce a trader's free collateral to less than the required margin by
            // withdrawing it before the match. No order fill may be recorded.
            vm.prank(longTrader);
            clearinghouse.withdrawMargin(10_000e6);
            bytes memory buySignature = _sign(LONG_KEY, buy);
            bytes memory sellSignature = _sign(SHORT_KEY, sell);
            vm.expectRevert(PerpV2Clearinghouse.InsufficientFreeCollateral.selector);
            settlement.executeMatch(buy, buySignature, sell, sellSignature, BTC_QUANTITY, BTC_PRICE);
            require(settlement.filled(settlement.hashOrder(buy)) == 0, "ORDER_FILL_NOT_ROLLED_BACK");
            (int128 longSize,,) = clearinghouse.positions(longTrader, BTC);
            require(longSize == 0, "POSITION_SHOULD_NOT_OPEN");
        }

        function testReduceOnlyExecutionCanSettleAgainstStaleOracle() external {
            _openOneBtc();
            uint256 staleAt = block.timestamp + 91;
            vm.warp(staleAt);
            vm.prank(GUARDIAN);
            clearinghouse.setGlobalReduceOnly(true);

            PerpV2OrderSettlement.Order memory closeLong = _order(longTrader, false, 5, BTC_PRICE, true);
            PerpV2OrderSettlement.Order memory closeShort = _order(shortTrader, true, 5, BTC_PRICE, true);
            settlement.executeMatch(
                closeLong,
                _sign(LONG_KEY, closeLong),
                closeShort,
                _sign(SHORT_KEY, closeShort),
                BTC_QUANTITY / 2,
                BTC_PRICE
            );
            (int128 longSize,,) = clearinghouse.positions(longTrader, BTC);
            (int128 shortSize,,) = clearinghouse.positions(shortTrader, BTC);
            require(longSize == int128(BTC_QUANTITY / 2), "LONG_NOT_REDUCED");
            require(shortSize == -int128(BTC_QUANTITY / 2), "SHORT_NOT_REDUCED");
        }

        function testRiskGuardianCannotDisableReduceOnly() external {
            vm.expectRevert(PerpV2Clearinghouse.Unauthorized.selector);
            vm.prank(GUARDIAN);
            clearinghouse.setGlobalReduceOnly(false);
        }

        function testLiquidationFullyClosesEligiblePositionAgainstSignedRealLiquidity() external {
            _openOneBtc();
            vm.prank(liquidator);
            clearinghouse.depositMargin(DEPOSIT);
            _setOraclePrice(80_000e8);
            _setOraclePrice(64_000e8);
            _setOraclePrice(60_000e8);

            require(clearinghouse.accountEquity(longTrader, BTC) <= int256(15_000e6), "NOT_UNDER_MAINTENANCE");
            PerpV2OrderSettlement.Order memory liquidationOrder = _order(liquidator, true, 44, 60_000e8, false);
            liquidationEngine.liquidate(
                longTrader, liquidationOrder, _sign(LIQUIDATOR_KEY, liquidationOrder), BTC_QUANTITY, 60_000e8
            );

            (int128 longSize, uint128 longMargin,) = clearinghouse.positions(longTrader, BTC);
            (int128 backstopLong,,) = clearinghouse.positions(liquidator, BTC);
            (int128 shortSize,,) = clearinghouse.positions(shortTrader, BTC);
            require(longSize == 0 && longMargin == 0, "LIQUIDATEE_OPEN");
            require(backstopLong == int128(BTC_QUANTITY), "LIQUIDATOR_NOT_FILLED");
            require(shortSize == -int128(BTC_QUANTITY), "MARKET_NET_EXPOSURE");
            require(clearinghouse.freeCollateral(longTrader) == 19_300e6, "PENALTY_NOT_CAPPED_TO_PROCEEDS");
            require(clearinghouse.freeCollateral(liquidator) == 30_240e6, "LIQUIDATOR_REWARD_OR_FEE");
            require(insurance.totalProtocolIncome() == 430e6, "INSURANCE_INCOME");
            require(clearinghouse.totalTraderCollateral() == 139_440e6, "POST_LIQUIDATION_LEDGER");
            _assertCollateralBacksTraderClaims();
        }

        function testHealthyPositionCannotBeLiquidated() external {
            _openOneBtc();
            PerpV2OrderSettlement.Order memory liquidationOrder = _order(liquidator, true, 45, BTC_PRICE, false);
            bytes memory signature = _sign(LIQUIDATOR_KEY, liquidationOrder);
            vm.expectRevert(PerpV2Clearinghouse.NotLiquidatable.selector);
            liquidationEngine.liquidate(longTrader, liquidationOrder, signature, BTC_QUANTITY, BTC_PRICE);
        }

        function testLiquidationGapRevertsAtomicallyWhenInsuranceIsUnderfunded() external {
            _openOneBtc();
            vm.prank(liquidator);
            clearinghouse.depositMargin(DEPOSIT);
            _setOraclePrice(80_000e8);
            _setOraclePrice(64_000e8);
            _setOraclePrice(51_200e8);
            _setOraclePrice(40_960e8);
            _setOraclePrice(32_768e8);

            PerpV2OrderSettlement.Order memory order = _order(liquidator, true, 46, 32_768e8, false);
            bytes memory signature = _sign(LIQUIDATOR_KEY, order);
            vm.expectRevert(PerpV2InsuranceFund.InsufficientReserve.selector);
            liquidationEngine.liquidate(longTrader, order, signature, BTC_QUANTITY, 32_768e8);

            require(settlement.filled(settlement.hashOrder(order)) == 0, "LIQUIDATION_FILL_NOT_ROLLED_BACK");
            (int128 size,,) = clearinghouse.positions(longTrader, BTC);
            require(size == int128(BTC_QUANTITY), "LIQUIDATEE_CHANGED_ON_FAILURE");
            _assertCollateralBacksTraderClaims();
        }

        function testSeededInsuranceCoversOnlyMeasuredLiquidationShortfall() external {
            _openOneBtc();
            vm.prank(liquidator);
            clearinghouse.depositMargin(DEPOSIT);
            usdc.mint(address(this), 18_000e6);
            usdc.approve(address(insurance), 18_000e6);
            insurance.deposit(18_000e6);
            _setOraclePrice(80_000e8);
            _setOraclePrice(64_000e8);
            _setOraclePrice(51_200e8);
            _setOraclePrice(40_960e8);
            _setOraclePrice(32_768e8);

            PerpV2OrderSettlement.Order memory order = _order(liquidator, true, 47, 32_768e8, false);
            liquidationEngine.liquidate(longTrader, order, _sign(LIQUIDATOR_KEY, order), BTC_QUANTITY, 32_768e8);

            require(insurance.totalCovered() == 17_232e6, "COVERAGE_NOT_MEASURED_LOSS");
            require(insurance.availableReserve() == 884_384_000, "INSURANCE_REMAINDER");
            require(clearinghouse.totalTraderCollateral() == 129_767_232_000, "BAD_DEBT_LEDGER");
            (int128 size, uint128 margin,) = clearinghouse.positions(longTrader, BTC);
            require(size == 0 && margin == 0, "LIQUIDATION_DID_NOT_CLOSE");
            _assertCollateralBacksTraderClaims();
        }

        function _openOneBtc() private {
            _executePair(BTC_QUANTITY, BTC_PRICE, 11, false);
            _assertCollateralBacksTraderClaims();
        }

        function _depositForBoth(uint256 amount) private {
            usdc.mint(longTrader, amount);
            usdc.mint(shortTrader, amount);
            vm.prank(longTrader);
            clearinghouse.depositMargin(amount);
            vm.prank(shortTrader);
            clearinghouse.depositMargin(amount);
        }

        function _withdrawForBoth(uint256 amount) private {
            if (clearinghouse.freeCollateral(longTrader) < amount || clearinghouse.freeCollateral(shortTrader) < amount)
            {
                return;
            }
            vm.prank(longTrader);
            clearinghouse.withdrawMargin(amount);
            vm.prank(shortTrader);
            clearinghouse.withdrawMargin(amount);
        }

        function _addPositionMarginForBoth(uint256 amount) private {
            (int128 longQuantity,,) = clearinghouse.positions(longTrader, BTC);
            (int128 shortQuantity,,) = clearinghouse.positions(shortTrader, BTC);
            if (
                longQuantity == 0 || shortQuantity == 0 || clearinghouse.freeCollateral(longTrader) < amount
                    || clearinghouse.freeCollateral(shortTrader) < amount
            ) return;
            vm.prank(longTrader);
            clearinghouse.addPositionMargin(BTC, amount);
            vm.prank(shortTrader);
            clearinghouse.addPositionMargin(BTC, amount);
        }

        function _removeHealthyPositionMargin() private {
            (uint128 price,) = oracle.getPrice(BTC);
            (int128 longQuantity,,) = clearinghouse.positions(longTrader, BTC);
            (int128 shortQuantity,,) = clearinghouse.positions(shortTrader, BTC);
            _removeHealthyPositionMarginFor(longTrader, longQuantity, price);
            _removeHealthyPositionMarginFor(shortTrader, shortQuantity, price);
        }

        function _removeHealthyPositionMarginFor(address trader, int128 quantity, uint128 price) private {
            if (quantity == 0) return;
            (, uint128 positionMargin,) = clearinghouse.positions(trader, BTC);
            if (positionMargin < 1e6) return;
            uint256 notional = PerpV2Math.notionalUsdc(_abs128(quantity), price);
            uint256 required = PerpV2Math.marginRequirement(notional, 5_000);
            int256 equity = clearinghouse.accountEquity(trader, BTC);
            if (equity < int256(required + 1e6)) return;
            vm.prank(trader);
            clearinghouse.removePositionMargin(BTC, 1e6);
        }

        function _openSmallMatchedPosition(uint64 step) private {
            (uint128 price,) = oracle.getPrice(BTC);
            uint128 quantity = BTC_QUANTITY / 100;
            uint256 estimatedMargin = PerpV2Math.marginRequirement(PerpV2Math.notionalUsdc(quantity, price), 5_000);
            uint256 estimatedFee = PerpV2Math.feeUsdc(PerpV2Math.notionalUsdc(quantity, price), 10);
            uint256 requiredFree = estimatedMargin + estimatedFee;
            if (
                clearinghouse.freeCollateral(longTrader) < requiredFree
                    || clearinghouse.freeCollateral(shortTrader) < requiredFree
            ) return;
            _executePair(quantity, price, 100 + step * 2, false);
        }

        function _closeSmallMatchedPosition(uint64 step) private {
            (int128 longQuantity,,) = clearinghouse.positions(longTrader, BTC);
            (int128 shortQuantity,,) = clearinghouse.positions(shortTrader, BTC);
            uint128 quantity = BTC_QUANTITY / 100;
            if (longQuantity < int128(quantity) || shortQuantity > -int128(quantity)) return;
            (uint128 price,) = oracle.getPrice(BTC);
            _executeClosePair(quantity, price, 200 + step * 2);
        }

        function _closeAllMatchedPosition(uint64 step) private {
            (int128 longQuantity,,) = clearinghouse.positions(longTrader, BTC);
            (int128 shortQuantity,,) = clearinghouse.positions(shortTrader, BTC);
            if (longQuantity == 0 || shortQuantity == 0) return;
            require(longQuantity == -shortQuantity, "STATEFUL_POSITION_MISMATCH");
            (uint128 price,) = oracle.getPrice(BTC);
            _executeClosePair(uint128(longQuantity), price, 300 + step * 2);
        }

        function _executePair(uint128 quantity, uint128 price, uint64 nonce, bool reduceOnly) private {
            PerpV2OrderSettlement.Order memory buy =
                _orderWithQuantity(longTrader, true, nonce, quantity, price, reduceOnly);
            PerpV2OrderSettlement.Order memory sell =
                _orderWithQuantity(shortTrader, false, nonce, quantity, price, reduceOnly);
            settlement.executeMatch(buy, _sign(LONG_KEY, buy), sell, _sign(SHORT_KEY, sell), quantity, price);
        }

        function _executeClosePair(uint128 quantity, uint128 price, uint64 nonce) private {
            PerpV2OrderSettlement.Order memory buy = _orderWithQuantity(shortTrader, true, nonce, quantity, price, true);
            PerpV2OrderSettlement.Order memory sell = _orderWithQuantity(
                longTrader, false, nonce, quantity, price, true
            );
            settlement.executeMatch(buy, _sign(SHORT_KEY, buy), sell, _sign(LONG_KEY, sell), quantity, price);
        }

        function _assertTraderLedgerAndExposure() private view {
            (, uint128 longMargin,) = clearinghouse.positions(longTrader, BTC);
            (, uint128 shortMargin,) = clearinghouse.positions(shortTrader, BTC);
            uint256 modeledClaims = clearinghouse.freeCollateral(longTrader) + clearinghouse.freeCollateral(shortTrader)
                + uint256(longMargin) + uint256(shortMargin);
            require(clearinghouse.totalTraderCollateral() == modeledClaims, "TRADER_LEDGER_MISMATCH");
            (uint128 longQuantity, uint128 shortQuantity,) = clearinghouse.marketAccounting(BTC);
            require(longQuantity == shortQuantity, "STATEFUL_OPEN_INTEREST_MISMATCH");
        }

        function _assertCollateralBacksTraderClaims() private view {
            (uint256 held, uint256 claims, bool solvent) = clearinghouse.collateralAccounting();
            require(solvent && held >= claims, "TRADER_CLAIMS_NOT_BACKED");
            (uint256 actualReserve, uint256 accountedReserve, bool reserveSolvent) = insurance.reserveAccounting();
            require(reserveSolvent && actualReserve >= accountedReserve, "INSURANCE_RESERVE_NOT_BACKED");
        }

        function _setOraclePrice(uint128 price) private {
            vm.warp(block.timestamp + 2);
            oracle.setPrice(BTC, price, uint64(block.timestamp), SOURCE_HASH);
        }

        function _order(address trader, bool isBuy, uint64 nonce, uint128 price, bool reduceOnly)
            private
            view
            returns (PerpV2OrderSettlement.Order memory)
        {
            return _orderWithQuantity(trader, isBuy, nonce, BTC_QUANTITY, price, reduceOnly);
        }

        function _orderWithQuantity(
            address trader,
            bool isBuy,
            uint64 nonce,
            uint128 quantity,
            uint128 price,
            bool reduceOnly
        ) private view returns (PerpV2OrderSettlement.Order memory) {
            return PerpV2OrderSettlement.Order({
                trader: trader,
                marketId: BTC,
                isBuy: isBuy,
                quantity: quantity,
                limitPrice: price,
                nonce: nonce,
                expiry: uint64(block.timestamp + 1 hours),
                maxFeeBps: 100,
                reduceOnly: reduceOnly
            });
        }

        function _sign(uint256 privateKey, PerpV2OrderSettlement.Order memory order)
            private
            returns (bytes memory signature)
        {
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, settlement.hashOrder(order));
            signature = abi.encodePacked(r, s, v);
        }

        function _abs128(int128 value) private pure returns (uint128) {
            return uint128(value < 0 ? -value : value);
        }
    }
