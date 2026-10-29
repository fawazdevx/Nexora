// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IPerpV2FillExecutor, IPerpV2MarketRegistry} from "../src/perps/v2/IPerpV2.sol";
import {PerpV2MarketRegistry} from "../src/perps/v2/PerpV2MarketRegistry.sol";
import {PerpV2OrderSettlement} from "../src/perps/v2/PerpV2OrderSettlement.sol";

interface VmPerpV2 {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function expectRevert(bytes4 selector) external;
    function prank(address sender) external;
}

contract MockPerpV2Executor is IPerpV2FillExecutor {
    bool public shouldRevert;
    address public lastTraderA;
    address public lastTraderB;
    bytes32 public lastMarketId;
    bool public lastAIsBuy;
    uint128 public lastQuantity;
    uint128 public lastPrice;
    uint16 public lastFeeBps;
    bool public lastMarketReduceOnly;
    bool public lastAReduceOnly;
    bool public lastBReduceOnly;
    uint256 public calls;
    address public liquidatee;
    address public liquidator;
    uint256 public liquidationCalls;

    error ForcedFailure();

    function setShouldRevert(bool value) external {
        shouldRevert = value;
    }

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
    ) external override {
        if (shouldRevert) revert ForcedFailure();
        lastTraderA = traderA;
        lastTraderB = traderB;
        lastMarketId = marketId;
        lastAIsBuy = aIsBuy;
        lastQuantity = quantity;
        lastPrice = executionPrice;
        lastFeeBps = tradeFeeBps;
        lastMarketReduceOnly = marketReduceOnly;
        lastAReduceOnly = aReduceOnly;
        lastBReduceOnly = bReduceOnly;
        calls += 1;
    }

    function settleLiquidationFill(
        address liquidatee_,
        address liquidator_,
        bytes32,
        bool,
        uint128,
        uint128,
        uint16,
        uint16,
        bool
    ) external override {
        if (shouldRevert) revert ForcedFailure();
        liquidatee = liquidatee_;
        liquidator = liquidator_;
        liquidationCalls += 1;
    }
}

contract Mock1271Signer {
    mapping(bytes32 digest => bool) public approvedDigest;
    bytes4 private constant MAGIC = 0x1626ba7e;

    function approve(bytes32 digest) external {
        approvedDigest[digest] = true;
    }

    function isValidSignature(bytes32 digest, bytes calldata) external view returns (bytes4) {
        return approvedDigest[digest] ? MAGIC : bytes4(0xffffffff);
    }
}

contract PerpV2OrderSettlementTest {
    VmPerpV2 private constant vm = VmPerpV2(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant BUYER_KEY = 0xA11CE;
    uint256 private constant SELLER_KEY = 0xB0B;
    bytes32 private constant BTC = keccak256("BTC/USD");
    uint128 private constant PRICE = 100_000e8;
    uint128 private constant QUANTITY = 1e10;

    PerpV2MarketRegistry private registry;
    PerpV2OrderSettlement private settlement;
    MockPerpV2Executor private executor;
    address private buyer;
    address private seller;

    function setUp() external {
        buyer = vm.addr(BUYER_KEY);
        seller = vm.addr(SELLER_KEY);
        registry = new PerpV2MarketRegistry(address(this), address(0xC0FFEE));
        executor = new MockPerpV2Executor();
        settlement = new PerpV2OrderSettlement(address(registry), address(executor), address(this));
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

    function testValidBilateralFillCallsExecutorWithSignedTerms() external {
        PerpV2OrderSettlement.Order memory buy = _order(buyer, true, 1, PRICE, false);
        PerpV2OrderSettlement.Order memory sell = _order(seller, false, 1, PRICE, false);
        settlement.executeMatch(buy, _sign(BUYER_KEY, buy), sell, _sign(SELLER_KEY, sell), QUANTITY, PRICE);

        require(executor.calls() == 1, "EXECUTOR_NOT_CALLED");
        require(executor.lastTraderA() == buyer && executor.lastTraderB() == seller, "TRADERS");
        require(executor.lastAIsBuy(), "SIDE");
        require(executor.lastQuantity() == QUANTITY && executor.lastPrice() == PRICE, "FILL");
        require(executor.lastFeeBps() == 10, "FEE");
        require(settlement.filled(settlement.hashOrder(buy)) == QUANTITY, "BUY_FILL_STATE");
        require(settlement.filled(settlement.hashOrder(sell)) == QUANTITY, "SELL_FILL_STATE");
    }

    function testPartialFillMayContinueButCannotOverfill() external {
        PerpV2OrderSettlement.Order memory buy = _order(buyer, true, 2, PRICE, false);
        PerpV2OrderSettlement.Order memory sell = _order(seller, false, 2, PRICE, false);
        bytes memory buySig = _sign(BUYER_KEY, buy);
        bytes memory sellSig = _sign(SELLER_KEY, sell);

        settlement.executeMatch(buy, buySig, sell, sellSig, QUANTITY / 2, PRICE);
        settlement.executeMatch(buy, buySig, sell, sellSig, QUANTITY / 2, PRICE);
        require(settlement.filled(settlement.hashOrder(buy)) == QUANTITY, "PARTIAL_FILL");

        vm.expectRevert(PerpV2OrderSettlement.InvalidFill.selector);
        settlement.executeMatch(buy, buySig, sell, sellSig, 1, PRICE);
    }

    function testRejectsPriceOutsideEitherSignedLimit() external {
        PerpV2OrderSettlement.Order memory buy = _order(buyer, true, 3, PRICE, false);
        PerpV2OrderSettlement.Order memory sell = _order(seller, false, 3, PRICE + 1, false);
        bytes memory buySig = _sign(BUYER_KEY, buy);
        bytes memory sellSig = _sign(SELLER_KEY, sell);
        vm.expectRevert(PerpV2OrderSettlement.PriceOutsideLimit.selector);
        settlement.executeMatch(buy, buySig, sell, sellSig, 1, PRICE);
    }

    function testRejectsSelfTradeAndSameSide() external {
        PerpV2OrderSettlement.Order memory buy = _order(buyer, true, 4, PRICE, false);
        PerpV2OrderSettlement.Order memory selfSell = _order(buyer, false, 5, PRICE, false);
        bytes memory buySig = _sign(BUYER_KEY, buy);
        bytes memory selfSellSig = _sign(BUYER_KEY, selfSell);
        vm.expectRevert(PerpV2OrderSettlement.SameTrader.selector);
        settlement.executeMatch(buy, buySig, selfSell, selfSellSig, 1, PRICE);

        PerpV2OrderSettlement.Order memory otherBuy = _order(seller, true, 6, PRICE, false);
        bytes memory otherBuySig = _sign(SELLER_KEY, otherBuy);
        vm.expectRevert(PerpV2OrderSettlement.SameSide.selector);
        settlement.executeMatch(buy, buySig, otherBuy, otherBuySig, 1, PRICE);
    }

    function testCancelledAndInvalidatedNoncesCannotFill() external {
        PerpV2OrderSettlement.Order memory buy = _order(buyer, true, 7, PRICE, false);
        PerpV2OrderSettlement.Order memory sell = _order(seller, false, 7, PRICE, false);
        vm.prank(buyer);
        settlement.cancelNonce(7);

        bytes memory buySig = _sign(BUYER_KEY, buy);
        bytes memory sellSig = _sign(SELLER_KEY, sell);
        vm.expectRevert(PerpV2OrderSettlement.NonceUnavailable.selector);
        settlement.executeMatch(buy, buySig, sell, sellSig, 1, PRICE);

        PerpV2OrderSettlement.Order memory buy2 = _order(buyer, true, 8, PRICE, false);
        bytes memory buy2Sig = _sign(BUYER_KEY, buy2);
        vm.prank(buyer);
        settlement.invalidateNoncesBefore(9);
        vm.expectRevert(PerpV2OrderSettlement.NonceUnavailable.selector);
        settlement.executeMatch(buy2, buy2Sig, sell, sellSig, 1, PRICE);
    }

    function testCannotReuseNonceForDifferentOrder() external {
        PerpV2OrderSettlement.Order memory buy = _order(buyer, true, 10, PRICE, false);
        PerpV2OrderSettlement.Order memory sell = _order(seller, false, 10, PRICE, false);
        settlement.executeMatch(buy, _sign(BUYER_KEY, buy), sell, _sign(SELLER_KEY, sell), 1, PRICE);

        PerpV2OrderSettlement.Order memory replacement = _order(buyer, true, 10, PRICE + 1, false);
        PerpV2OrderSettlement.Order memory sell2 = _order(seller, false, 11, PRICE + 1, false);
        bytes memory replacementSig = _sign(BUYER_KEY, replacement);
        bytes memory sell2Sig = _sign(SELLER_KEY, sell2);
        vm.expectRevert(PerpV2OrderSettlement.NonceAlreadyUsed.selector);
        settlement.executeMatch(replacement, replacementSig, sell2, sell2Sig, 1, PRICE + 1);
    }

    function testExecutorFailureRollsBackFillAndNonceState() external {
        PerpV2OrderSettlement.Order memory buy = _order(buyer, true, 12, PRICE, false);
        PerpV2OrderSettlement.Order memory sell = _order(seller, false, 12, PRICE, false);
        bytes memory buySig = _sign(BUYER_KEY, buy);
        bytes memory sellSig = _sign(SELLER_KEY, sell);
        executor.setShouldRevert(true);

        vm.expectRevert(MockPerpV2Executor.ForcedFailure.selector);
        settlement.executeMatch(buy, buySig, sell, sellSig, 1, PRICE);

        require(settlement.filled(settlement.hashOrder(buy)) == 0, "FILL_NOT_ROLLED_BACK");
        require(settlement.orderForNonce(buyer, 12) == bytes32(0), "NONCE_NOT_ROLLED_BACK");
    }

    function testEip1271ContractWalletSignature() external {
        Mock1271Signer contractTrader = new Mock1271Signer();
        PerpV2OrderSettlement.Order memory buy = _order(address(contractTrader), true, 13, PRICE, false);
        PerpV2OrderSettlement.Order memory sell = _order(seller, false, 13, PRICE, false);
        contractTrader.approve(settlement.hashOrder(buy));
        settlement.executeMatch(buy, hex"0102", sell, _sign(SELLER_KEY, sell), 1, PRICE);
        require(executor.calls() == 1, "1271_NOT_ACCEPTED");
    }

    function testRejectsFeeAboveUserSignedMaximum() external {
        PerpV2OrderSettlement.Order memory buy = _order(buyer, true, 14, PRICE, false);
        PerpV2OrderSettlement.Order memory sell = _order(seller, false, 14, PRICE, false);
        buy.maxFeeBps = 9;
        sell.maxFeeBps = 9;
        bytes memory buySig = _sign(BUYER_KEY, buy);
        bytes memory sellSig = _sign(SELLER_KEY, sell);
        vm.expectRevert(PerpV2OrderSettlement.FeeLimitExceeded.selector);
        settlement.executeMatch(buy, buySig, sell, sellSig, 1, PRICE);
    }

    function testMarketReduceOnlyStatusIsPassedToRiskExecutor() external {
        registry.setEmergencyStatus(BTC, true, true);
        PerpV2OrderSettlement.Order memory buy = _order(buyer, true, 15, PRICE, true);
        PerpV2OrderSettlement.Order memory sell = _order(seller, false, 15, PRICE, true);
        settlement.executeMatch(buy, _sign(BUYER_KEY, buy), sell, _sign(SELLER_KEY, sell), 1, PRICE);
        require(executor.lastMarketReduceOnly(), "MARKET_STATUS_NOT_FORWARDED");
    }

    function _order(address trader, bool isBuy, uint64 nonce, uint128 limitPrice, bool reduceOnly)
        private
        view
        returns (PerpV2OrderSettlement.Order memory)
    {
        return PerpV2OrderSettlement.Order({
            trader: trader,
            marketId: BTC,
            isBuy: isBuy,
            quantity: QUANTITY,
            limitPrice: limitPrice,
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
        bytes32 digest = settlement.hashOrder(order);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, digest);
        signature = abi.encodePacked(r, s, v);
    }
}
