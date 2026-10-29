// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {PerpV2Math} from "../src/perps/v2/PerpV2Math.sol";

contract PerpV2MathHarness {
    function notional(uint128 quantity, uint128 price) external pure returns (uint256) {
        return PerpV2Math.notionalUsdc(quantity, price);
    }

    function upnl(int128 quantity, uint256 entryValueRaw, uint128 markPrice) external pure returns (int256) {
        return PerpV2Math.unrealizedPnlUsdc(quantity, entryValueRaw, markPrice);
    }

    function pnl(bool isLong, uint128 quantity, uint256 entryValueRaw, uint128 price) external pure returns (int256) {
        return PerpV2Math.realizedPnlUsdc(isLong, quantity, entryValueRaw, price);
    }

    function margin(uint256 notionalUsdc, uint16 marginBps) external pure returns (uint256) {
        return PerpV2Math.marginRequirement(notionalUsdc, marginBps);
    }

    function fee(uint256 notionalUsdc, uint16 feeBps) external pure returns (uint256) {
        return PerpV2Math.feeUsdc(notionalUsdc, feeBps);
    }
}

contract PerpV2MathTest {
    PerpV2MathHarness private math = new PerpV2MathHarness();

    function testOneBitcoinNotionalAndProfitUseSixDecimalUsdc() external view {
        uint128 quantity = 1e10;
        uint128 entry = 100_000e8;
        uint128 mark = 110_000e8;
        uint256 entryValueRaw = uint256(quantity) * entry;
        require(math.notional(quantity, entry) == 100_000e6, "NOTIONAL");
        require(math.upnl(int128(quantity), entryValueRaw, mark) == int256(10_000e6), "LONG_PNL");
        require(math.upnl(-int128(quantity), entryValueRaw, mark) == -int256(10_000e6), "SHORT_PNL");
    }

    function testLossesRoundAwayAndProfitsRoundDown() external view {
        uint128 quantity = 1;
        uint256 entryValueRaw = 100_000_000;
        require(math.pnl(true, quantity, entryValueRaw, 0.99e8) == -int256(1), "LOSS_ROUND");
        require(math.pnl(true, quantity, entryValueRaw, 1.01e8) == 0, "PROFIT_ROUND");
    }

    function testMarginAndFeeRoundUpToAvoidUndercharging() external view {
        require(math.margin(10_001, 5_000) == 5_001, "MARGIN_ROUND");
        require(math.fee(10_001, 10) == 11, "FEE_ROUND");
    }

    function testFuzzNotionalNeverRoundsBelowExactProduct(uint128 quantity, uint128 price) external view {
        if (quantity == 0 || price == 0) return;
        uint256 product = uint256(quantity) * uint256(price);
        uint256 result = math.notional(quantity, price);
        require(result * 1e12 >= product, "NOTIONAL_ROUNDED_DOWN");
        require(result == product / 1e12 || result == product / 1e12 + 1, "NOTIONAL_BAD_DIVISION");
    }

    function testFuzzMarginIsAtLeastExactBps(uint128 notionalUsdc, uint16 marginBps) external view {
        if (marginBps == 0 || marginBps > 10_000) return;
        uint256 result = math.margin(notionalUsdc, marginBps);
        require(result * 10_000 >= uint256(notionalUsdc) * marginBps, "MARGIN_UNDERCHARGED");
    }
}
