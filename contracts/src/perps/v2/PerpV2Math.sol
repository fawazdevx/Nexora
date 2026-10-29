// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Unit-safe integer math for linear USDC-margined perps.
/// @dev Quantity is 1e10 base units, price is 1e8 USD, USDC is 1e6 units.
library PerpV2Math {
    uint256 internal constant QUANTITY_PRICE_SCALE = 1e12;
    uint256 internal constant BPS = 10_000;

    error InvalidMathInput();
    error MathOverflow();

    function notionalUsdc(uint128 quantity, uint128 price) internal pure returns (uint256) {
        if (quantity == 0 || price == 0) revert InvalidMathInput();
        uint256 product = uint256(quantity) * uint256(price);
        return _divUp(product, QUANTITY_PRICE_SCALE);
    }

    /// @dev entryValueRaw is quantity(1e10) * price(1e8), so divide by 1e12 for USDC(1e6).
    /// Positive PnL rounds down and losses round away from zero.
    function unrealizedPnlUsdc(int128 signedQuantity, uint256 entryValueRaw, uint128 markPrice)
        internal
        pure
        returns (int256)
    {
        if (signedQuantity == 0 || markPrice == 0) revert InvalidMathInput();
        uint256 quantity = _abs(signedQuantity);
        uint256 currentValueRaw = quantity * uint256(markPrice);
        bool isLong = signedQuantity > 0;
        if (isLong && currentValueRaw >= entryValueRaw) {
            return int256((currentValueRaw - entryValueRaw) / QUANTITY_PRICE_SCALE);
        }
        if (isLong) return -int256(_divUp(entryValueRaw - currentValueRaw, QUANTITY_PRICE_SCALE));
        if (entryValueRaw >= currentValueRaw) {
            return int256((entryValueRaw - currentValueRaw) / QUANTITY_PRICE_SCALE);
        }
        return -int256(_divUp(currentValueRaw - entryValueRaw, QUANTITY_PRICE_SCALE));
    }

    function realizedPnlUsdc(bool isLong, uint128 quantity, uint256 entryValueRaw, uint128 executionPrice)
        internal
        pure
        returns (int256)
    {
        if (quantity == 0 || executionPrice == 0) revert InvalidMathInput();
        uint256 executionValueRaw = uint256(quantity) * uint256(executionPrice);
        if (isLong && executionValueRaw >= entryValueRaw) {
            return int256((executionValueRaw - entryValueRaw) / QUANTITY_PRICE_SCALE);
        }
        if (isLong) return -int256(_divUp(entryValueRaw - executionValueRaw, QUANTITY_PRICE_SCALE));
        if (entryValueRaw >= executionValueRaw) {
            return int256((entryValueRaw - executionValueRaw) / QUANTITY_PRICE_SCALE);
        }
        return -int256(_divUp(executionValueRaw - entryValueRaw, QUANTITY_PRICE_SCALE));
    }

    function marginRequirement(uint256 notional, uint16 marginBps) internal pure returns (uint256) {
        if (marginBps == 0 || marginBps > BPS) revert InvalidMathInput();
        return _divUp(notional * uint256(marginBps), BPS);
    }

    function feeUsdc(uint256 notional, uint16 feeBps) internal pure returns (uint256) {
        return _divUp(notional * uint256(feeBps), BPS);
    }

    function _abs(int128 value) private pure returns (uint256) {
        if (value == type(int128).min) revert MathOverflow();
        return uint256(uint128(value < 0 ? -value : value));
    }

    function _divUp(uint256 numerator, uint256 denominator) private pure returns (uint256) {
        uint256 quotient = numerator / denominator;
        if (numerator % denominator != 0) {
            if (quotient == type(uint256).max) revert MathOverflow();
            quotient += 1;
        }
        return quotient;
    }
}
