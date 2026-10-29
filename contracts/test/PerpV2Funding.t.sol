// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../src/interfaces/IERC20.sol";
import {IPerpV2MarketRegistry} from "../src/perps/v2/IPerpV2.sol";
import {PerpV2MarketRegistry} from "../src/perps/v2/PerpV2MarketRegistry.sol";
import {PerpV2FundingOracle} from "../src/perps/v2/PerpV2FundingOracle.sol";
import {PerpV2Collateral} from "../src/perps/v2/PerpV2Collateral.sol";
import {PerpV2InsuranceFund} from "../src/perps/v2/PerpV2InsuranceFund.sol";
import {PerpV2Clearinghouse} from "../src/perps/v2/PerpV2Clearinghouse.sol";
import {PerpV2OrderSettlement} from "../src/perps/v2/PerpV2OrderSettlement.sol";
import {PerpV2LiquidationEngine} from "../src/perps/v2/PerpV2LiquidationEngine.sol";
import {PerpV2Math} from "../src/perps/v2/PerpV2Math.sol";

contract FundingMockUsdc is IERC20 {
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

interface VmPerpV2Funding {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function expectRevert(bytes4 selector) external;
    function expectRevert() external;
    function prank(address sender) external;
    function warp(uint256 timestamp) external;
}

contract PerpV2FundingTest {
    VmPerpV2Funding private constant vm = VmPerpV2Funding(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant LONG_KEY = 0xA11CE;
    uint256 private constant SHORT_KEY = 0xB0B;
    uint256 private constant DEPOSIT = 60_000e6;
    uint128 private constant BTC_PRICE = 100_000e8;
    uint128 private constant BTC_QUANTITY = 1e10;
    uint128 private constant MARK_PREMIUM = 101_000e8; // +1% over index -> clamps to the 5 bps cap
    uint64 private constant INTERVAL = 8 hours;
    bytes32 private constant BTC = keccak256("BTC/USD");
    bytes32 private constant SOURCE_HASH = keccak256("testnet:mark+index:btc-usd");

    FundingMockUsdc private usdc;
    PerpV2MarketRegistry private registry;
    PerpV2FundingOracle private oracle;
    PerpV2Collateral private collateral;
    PerpV2InsuranceFund private insurance;
    PerpV2Clearinghouse private clearinghouse;
    PerpV2OrderSettlement private settlement;
    PerpV2LiquidationEngine private liquidationEngine;
    address private longTrader;
    address private shortTrader;
    address private constant GUARDIAN = address(0xC0FFEE);
    address private constant TREASURY = address(0xFEE);

    function setUp() external {
        vm.warp(1_000_000);
        longTrader = vm.addr(LONG_KEY);
        shortTrader = vm.addr(SHORT_KEY);
        usdc = new FundingMockUsdc();
        registry = new PerpV2MarketRegistry(address(this), GUARDIAN);
        registry.configureMarket(BTC, _config());
        oracle = new PerpV2FundingOracle(address(this), address(this), address(registry));
        _postPrices(BTC_PRICE, BTC_PRICE);
        collateral = new PerpV2Collateral(address(this), address(usdc));
        insurance = new PerpV2InsuranceFund(address(this), address(usdc), address(collateral));
        clearinghouse = new PerpV2Clearinghouse(
            address(this), GUARDIAN, TREASURY, address(registry), address(oracle), address(collateral),
            address(insurance), address(0), 5_000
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
        vm.prank(longTrader);
        clearinghouse.depositMargin(DEPOSIT);
        vm.prank(shortTrader);
        clearinghouse.depositMargin(DEPOSIT);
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
            maxPositionNotionalUsdc: 250_000e6,
            maxOpenInterestUsdc: 500_000e6,
            fundingIntervalSeconds: INTERVAL,
            twapWindowSeconds: INTERVAL,
            fundingRateCapWad: 5e14
        });
    }

    // --- Tests ---

    function testFirstPokeSeedsWithoutAccrual() external {
        _openOneBtc();
        clearinghouse.pokeFunding(BTC);
        require(clearinghouse.cumulativeFundingIndex(BTC) == 0, "SEED_ACCRUED");
        require(clearinghouse.lastFundingTime(BTC) == uint64(block.timestamp), "SEED_TIME");
    }

    function testPokeAccruesPositiveFundingIndex() external {
        _openOneBtc();
        _accruePositiveFundingInterval();
        // rate clamps to 5e14; index += 5e14 * 100_000e8 = 5e27.
        require(clearinghouse.cumulativeFundingIndex(BTC) == int256(5e27), "INDEX_ACCRUAL");
        require(clearinghouse.lastFundingRateWad(BTC) == int256(5e14), "RATE_CLAMPED");
    }

    function testPokeRevertsBeforeIntervalElapses() external {
        _openOneBtc();
        clearinghouse.pokeFunding(BTC); // seed
        vm.expectRevert(PerpV2Clearinghouse.FundingIntervalNotElapsed.selector);
        clearinghouse.pokeFunding(BTC);
    }

    function testPokeRevertsOnStaleOracle() external {
        _openOneBtc();
        clearinghouse.pokeFunding(BTC); // seed
        vm.warp(block.timestamp + INTERVAL); // interval elapsed but no fresh report
        vm.expectRevert(); // getPrice -> PriceStale
        clearinghouse.pokeFunding(BTC);
    }

    function testEmptyMarketReAnchorsWithoutAccrual() external {
        // No positions opened.
        vm.warp(block.timestamp + 2); // past the setUp observation for monotonicity
        _postPrices(MARK_PREMIUM, BTC_PRICE);
        clearinghouse.pokeFunding(BTC); // seed
        vm.warp(block.timestamp + INTERVAL);
        _postPrices(MARK_PREMIUM, BTC_PRICE);
        clearinghouse.pokeFunding(BTC); // idle market -> re-anchor, no accrual
        require(clearinghouse.cumulativeFundingIndex(BTC) == 0, "IDLE_ACCRUED");
    }

    function testLongPaysShortZeroSum() external {
        _openOneBtc();
        _accruePositiveFundingInterval();

        require(clearinghouse.pendingFunding(longTrader, BTC) == int256(50e6), "LONG_OWES_50");
        require(clearinghouse.pendingFunding(shortTrader, BTC) == -int256(50e6), "SHORT_DUE_50");

        (, uint128 longBefore,) = clearinghouse.positions(longTrader, BTC);
        (, uint128 shortBefore,) = clearinghouse.positions(shortTrader, BTC);
        // Settle the payer (long) first so the recipient (short) draws from the funded pool, not insurance.
        vm.prank(longTrader);
        clearinghouse.addPositionMargin(BTC, 1e6);
        vm.prank(shortTrader);
        clearinghouse.addPositionMargin(BTC, 1e6);
        (, uint128 longAfter,) = clearinghouse.positions(longTrader, BTC);
        (, uint128 shortAfter,) = clearinghouse.positions(shortTrader, BTC);

        require(int256(uint256(longAfter)) - int256(uint256(longBefore)) == int256(1e6) - int256(50e6), "LONG_PAID");
        require(int256(uint256(shortAfter)) - int256(uint256(shortBefore)) == int256(1e6) + int256(50e6), "SHORT_GOT");
        require(clearinghouse.fundingCollected(BTC) == 0, "POOL_NOT_DRAINED");
        require(clearinghouse.pendingFunding(longTrader, BTC) == 0, "LONG_SETTLED");
        require(clearinghouse.pendingFunding(shortTrader, BTC) == 0, "SHORT_SETTLED");
        _assertBackedAndBalanced();
    }

    function testFundingFoldedIntoAccountEquity() external {
        _openOneBtc();
        _accruePositiveFundingInterval();

        int256 pendingLong = clearinghouse.pendingFunding(longTrader, BTC);
        require(pendingLong == int256(50e6), "LONG_PENDING");
        (uint128 mark,) = oracle.getPrice(BTC);
        (, uint128 margin, uint256 entryValue) = clearinghouse.positions(longTrader, BTC);
        int256 expected = int256(uint256(margin))
            + PerpV2Math.unrealizedPnlUsdc(int128(BTC_QUANTITY), entryValue, mark) - pendingLong;
        require(clearinghouse.accountEquity(longTrader, BTC) == expected, "EQUITY_FOLDS_FUNDING");
    }

    function testDepositDoesNotSettleButMarginOpsDo() external {
        _openOneBtc();
        _accruePositiveFundingInterval();
        require(clearinghouse.pendingFunding(longTrader, BTC) == int256(50e6), "PENDING_BEFORE");

        // Depositing free collateral must NOT settle position funding.
        usdc.mint(longTrader, 100e6);
        vm.prank(longTrader);
        clearinghouse.depositMargin(100e6);
        require(clearinghouse.pendingFunding(longTrader, BTC) == int256(50e6), "DEPOSIT_SETTLED");

        // A position-margin op settles it.
        vm.prank(longTrader);
        clearinghouse.addPositionMargin(BTC, 1e6);
        require(clearinghouse.pendingFunding(longTrader, BTC) == 0, "ADD_DID_NOT_SETTLE");
    }

    function testStalePositionSettlesAcrossManyIntervalsWithoutRevert() external {
        _openOneBtc();
        vm.warp(block.timestamp + 2);
        _postPrices(MARK_PREMIUM, BTC_PRICE); // premium in effect before seeding, so every window carries it
        clearinghouse.pokeFunding(BTC); // seed
        for (uint256 i; i < 5; ++i) {
            vm.warp(block.timestamp + INTERVAL);
            _postPrices(MARK_PREMIUM, BTC_PRICE);
            clearinghouse.pokeFunding(BTC);
        }
        // 5 intervals of 50e6 each accumulated on one untouched position; must settle, never revert on the cap.
        require(clearinghouse.pendingFunding(longTrader, BTC) == int256(250e6), "ACCUMULATED_FUNDING");
        (, uint128 before,) = clearinghouse.positions(longTrader, BTC);
        vm.prank(longTrader);
        clearinghouse.addPositionMargin(BTC, 1e6);
        (, uint128 afterMargin,) = clearinghouse.positions(longTrader, BTC);
        require(int256(uint256(afterMargin)) - int256(uint256(before)) == int256(1e6) - int256(250e6), "MULTI_SETTLE");
        _assertBackedAndBalanced();
    }

    function testDustSweepsToInsuranceWithoutChangingClaims() external {
        _openOneBtc();
        _accruePositiveFundingInterval();
        // Settle only the payer so the pool holds funding not yet handed to the recipient.
        vm.prank(longTrader);
        clearinghouse.addPositionMargin(BTC, 1e6);
        require(clearinghouse.fundingCollected(BTC) == 50e6, "POOL_FUNDED");

        uint256 incomeBefore = insurance.totalProtocolIncome();
        uint256 claimsBefore = clearinghouse.totalTraderCollateral();
        clearinghouse.sweepFundingSurplus(BTC);
        require(clearinghouse.fundingCollected(BTC) == 0, "POOL_NOT_SWEPT");
        require(insurance.totalProtocolIncome() == incomeBefore + 50e6, "INSURANCE_INCOME");
        require(clearinghouse.totalTraderCollateral() == claimsBefore, "CLAIMS_CHANGED");
        _assertBackedAndBalanced();
    }

    // --- Helpers ---

    function _openOneBtc() private {
        PerpV2OrderSettlement.Order memory buy = _order(longTrader, true, 1, BTC_PRICE, false);
        PerpV2OrderSettlement.Order memory sell = _order(shortTrader, false, 1, BTC_PRICE, false);
        settlement.executeMatch(buy, _sign(LONG_KEY, buy), sell, _sign(SHORT_KEY, sell), BTC_QUANTITY, BTC_PRICE);
        _assertBackedAndBalanced();
    }

    /// @dev Establishes a persistent +premium across a full interval, then accrues it into the index.
    function _accruePositiveFundingInterval() private {
        vm.warp(block.timestamp + 2); // move past the setUp/open observation for monotonicity
        _postPrices(MARK_PREMIUM, BTC_PRICE);
        clearinghouse.pokeFunding(BTC); // seed anchors with the premium already in effect
        vm.warp(block.timestamp + INTERVAL);
        _postPrices(MARK_PREMIUM, BTC_PRICE); // refresh oracle so the poke passes freshness; window was all +premium
        clearinghouse.pokeFunding(BTC); // elapsed == exactly INTERVAL -> increment == 5e27
    }

    function _postPrices(uint128 mark, uint128 index) private {
        oracle.setPrices(BTC, mark, index, uint64(block.timestamp), SOURCE_HASH);
    }

    function _assertBackedAndBalanced() private view {
        (uint256 held, uint256 claims, bool solvent) = clearinghouse.collateralAccounting();
        require(solvent && held >= claims, "CLAIMS_NOT_BACKED");
        (uint256 actualReserve, uint256 accountedReserve, bool reserveSolvent) = insurance.reserveAccounting();
        require(reserveSolvent && actualReserve >= accountedReserve, "RESERVE_NOT_BACKED");
        (, uint128 longMargin,) = clearinghouse.positions(longTrader, BTC);
        (, uint128 shortMargin,) = clearinghouse.positions(shortTrader, BTC);
        uint256 modeled = clearinghouse.freeCollateral(longTrader) + clearinghouse.freeCollateral(shortTrader)
            + uint256(longMargin) + uint256(shortMargin);
        require(clearinghouse.totalTraderCollateral() == modeled, "LEDGER_MISMATCH");
        (uint128 longQuantity, uint128 shortQuantity,) = clearinghouse.marketAccounting(BTC);
        require(longQuantity == shortQuantity, "EXPOSURE_MISMATCH");
    }

    function _order(address trader, bool isBuy, uint64 nonce, uint128 price, bool reduceOnly)
        private
        view
        returns (PerpV2OrderSettlement.Order memory)
    {
        return PerpV2OrderSettlement.Order({
            trader: trader,
            marketId: BTC,
            isBuy: isBuy,
            quantity: BTC_QUANTITY,
            limitPrice: price,
            nonce: nonce,
            expiry: uint64(block.timestamp + 1 hours),
            maxFeeBps: 100,
            reduceOnly: reduceOnly
        });
    }

    function _sign(uint256 privateKey, PerpV2OrderSettlement.Order memory order) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, settlement.hashOrder(order));
        return abi.encodePacked(r, s, v);
    }
}
