// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

library PerpMath {
    uint256 internal constant BPS = 10_000;

    error InvalidPrice();

    function notionalFromMargin(uint256 marginUsdc, uint256 leverageBps) internal pure returns (uint256) {
        return (marginUsdc * leverageBps) / BPS;
    }

    function pnl(bool isLong, uint256 entryPrice, uint256 markPrice, uint256 notionalUsdc)
        internal
        pure
        returns (int256)
    {
        if (entryPrice == 0 || markPrice == 0) revert InvalidPrice();
        if (markPrice == entryPrice || notionalUsdc == 0) return 0;

        uint256 diff = markPrice > entryPrice ? markPrice - entryPrice : entryPrice - markPrice;
        int256 value = int256((notionalUsdc * diff) / entryPrice);
        bool profitable = isLong ? markPrice > entryPrice : entryPrice > markPrice;
        return profitable ? value : -value;
    }

    function fee(uint256 notionalUsdc, uint256 feeBps) internal pure returns (uint256) {
        return (notionalUsdc * feeBps) / BPS;
    }

    function maintenanceMargin(uint256 notionalUsdc, uint256 maintenanceBps) internal pure returns (uint256) {
        return (notionalUsdc * maintenanceBps) / BPS;
    }

    function liquidatable(int256 equityUsdc, uint256 notionalUsdc, uint256 maintenanceBps)
        internal
        pure
        returns (bool)
    {
        return equityUsdc <= int256(maintenanceMargin(notionalUsdc, maintenanceBps));
    }

    function priceWithinSlippage(uint256 executionPrice, uint256 oraclePrice, uint256 maxSlippageBps)
        internal
        pure
        returns (bool)
    {
        if (oraclePrice == 0 || executionPrice == 0) revert InvalidPrice();
        uint256 diff = executionPrice > oraclePrice ? executionPrice - oraclePrice : oraclePrice - executionPrice;
        return (diff * BPS) / oraclePrice <= maxSlippageBps;
    }
}
