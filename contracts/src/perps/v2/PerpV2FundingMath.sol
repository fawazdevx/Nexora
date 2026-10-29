// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {PerpV2Math} from "./PerpV2Math.sol";

/// @notice Pure funding arithmetic for linear, isolated USDC positions.
/// @dev Not yet connected to the live clearinghouse. Rate inputs must be interval TWAPs.
library PerpV2FundingMath {
    uint256 internal constant RATE_SCALE = 1e18;
    // A hard protocol ceiling of 1% per funding interval; markets should configure materially lower caps.
    uint256 internal constant HARD_MAX_RATE_WAD = 1e16;
    // Matches the current registry's absolute maximum position notional, in six-decimal USDC units.
    uint256 internal constant HARD_MAX_NOTIONAL_USDC = 1_000_000e6;
    // Combined fixed-point scale for cumulative-index settlement: QUANTITY_PRICE_SCALE (1e12) * RATE_SCALE (1e18).
    // quantity (1e10 base) * cumulativeIndexDelta (rate 1e18 * price 1e8) / INDEX_SCALE = USDC (1e6).
    uint256 internal constant INDEX_SCALE = 1e30;

    error InvalidFundingInput();
    error FundingRateAboveHardCap();

    /// @notice Returns (mark TWAP - index TWAP) / index TWAP, clamped to a market cap.
    /// @dev Positive rate means longs pay shorts. No borrow-interest component is assumed.
    function rateWad(uint128 markTwap, uint128 indexTwap, uint256 marketCapWad)
        internal
        pure
        returns (int256 rate)
    {
        if (markTwap == 0 || indexTwap == 0 || marketCapWad == 0) revert InvalidFundingInput();
        if (marketCapWad > HARD_MAX_RATE_WAD) revert FundingRateAboveHardCap();

        int256 premiumWad = (int256(uint256(markTwap)) - int256(uint256(indexTwap))) * int256(RATE_SCALE)
            / int256(uint256(indexTwap));
        int256 cap = int256(marketCapWad);
        if (premiumWad > cap) return cap;
        if (premiumWad < -cap) return -cap;
        return premiumWad;
    }

    /// @notice Funding cash flow in USDC base units; positive means the trader pays, negative means receives.
    /// @dev Payers round up; recipients round down. This prevents rounding from creating net credits.
    function paymentUsdc(int128 signedQuantity, uint128 indexPrice, int256 rate)
        internal
        pure
        returns (int256 payment)
    {
        if (signedQuantity == 0 || rate == 0) return 0;
        if (indexPrice == 0) revert InvalidFundingInput();
        uint256 absoluteRate = _absRate(rate);
        if (absoluteRate > HARD_MAX_RATE_WAD) revert FundingRateAboveHardCap();

        uint256 absoluteQuantity = _absQuantity(signedQuantity);
        uint256 notional = PerpV2Math.notionalUsdc(uint128(absoluteQuantity), indexPrice);
        if (notional > HARD_MAX_NOTIONAL_USDC) revert InvalidFundingInput();
        uint256 numerator = notional * absoluteRate;
        uint256 amount = numerator / RATE_SCALE;
        bool isPayer = (signedQuantity > 0 && rate > 0) || (signedQuantity < 0 && rate < 0);
        if (isPayer && numerator % RATE_SCALE != 0) amount += 1;

        if (amount > uint256(type(int256).max)) revert InvalidFundingInput();
        payment = isPayer ? int256(amount) : -int256(amount);
    }

    /// @notice Per-poke increment added to a market's cumulative funding index.
    /// @dev increment = rate * indexPrice * elapsed / interval, carrying the sign of `rate`.
    ///      Over one full interval (elapsed == interval) this equals rate * indexPrice, so
    ///      settlementUsdc(quantity, that) equals a single-interval funding payment.
    function accrualIncrement(int256 rate, uint128 indexPrice, uint64 elapsed, uint64 interval)
        internal
        pure
        returns (int256)
    {
        if (interval == 0) revert InvalidFundingInput();
        if (rate == 0 || indexPrice == 0 || elapsed == 0) return 0;
        uint256 absoluteRate = _absRate(rate);
        if (absoluteRate > HARD_MAX_RATE_WAD) revert FundingRateAboveHardCap();
        uint256 ratePrice = absoluteRate * uint256(indexPrice);
        if (ratePrice / absoluteRate != uint256(indexPrice)) revert InvalidFundingInput();
        uint256 magnitude = ratePrice * uint256(elapsed);
        if (magnitude / ratePrice != uint256(elapsed)) revert InvalidFundingInput();
        uint256 increment = magnitude / uint256(interval);
        if (increment > uint256(type(int256).max)) revert InvalidFundingInput();
        return rate > 0 ? int256(increment) : -int256(increment);
    }

    /// @notice Funding owed for a position from an accumulated funding-index delta.
    /// @dev payment = signedQuantity * cumulativeIndexDelta / INDEX_SCALE. Positive = the trader pays.
    ///      Payers round up and recipients round down, so opposing equal quantities never net a credit.
    ///      Uncapped by design: an accumulated multi-interval delta must always settle, never revert.
    function settlementUsdc(int128 signedQuantity, int256 cumulativeIndexDelta)
        internal
        pure
        returns (int256 payment)
    {
        if (signedQuantity == 0 || cumulativeIndexDelta == 0) return 0;
        uint256 absoluteQuantity = _absQuantity(signedQuantity);
        uint256 absoluteDelta = _absRate(cumulativeIndexDelta);
        uint256 magnitude = absoluteQuantity * absoluteDelta;
        if (magnitude / absoluteQuantity != absoluteDelta) revert InvalidFundingInput();
        bool isPayer = (signedQuantity > 0) == (cumulativeIndexDelta > 0);
        uint256 amount = magnitude / INDEX_SCALE;
        if (isPayer && magnitude % INDEX_SCALE != 0) amount += 1;
        if (amount > uint256(type(int256).max)) revert InvalidFundingInput();
        payment = isPayer ? int256(amount) : -int256(amount);
    }

    function _absRate(int256 value) private pure returns (uint256) {
        if (value == type(int256).min) revert InvalidFundingInput();
        return uint256(value < 0 ? -value : value);
    }

    function _absQuantity(int128 value) private pure returns (uint256) {
        if (value == type(int128).min) revert InvalidFundingInput();
        return uint256(uint128(value < 0 ? -value : value));
    }
}
