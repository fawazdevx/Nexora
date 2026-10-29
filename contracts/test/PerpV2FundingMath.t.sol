// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {PerpV2FundingMath} from "../src/perps/v2/PerpV2FundingMath.sol";

contract PerpV2FundingMathHarness {
    function rate(uint128 markTwap, uint128 indexTwap, uint256 capWad) external pure returns (int256) {
        return PerpV2FundingMath.rateWad(markTwap, indexTwap, capWad);
    }

    function payment(int128 quantity, uint128 indexPrice, int256 rateWad) external pure returns (int256) {
        return PerpV2FundingMath.paymentUsdc(quantity, indexPrice, rateWad);
    }

    function settlement(int128 quantity, int256 cumulativeIndexDelta) external pure returns (int256) {
        return PerpV2FundingMath.settlementUsdc(quantity, cumulativeIndexDelta);
    }

    function accrual(int256 rateWad, uint128 indexPrice, uint64 elapsed, uint64 interval) external pure returns (int256) {
        return PerpV2FundingMath.accrualIncrement(rateWad, indexPrice, elapsed, interval);
    }
}

contract PerpV2FundingMathTest {
    PerpV2FundingMathHarness private math = new PerpV2FundingMathHarness();
    uint256 private constant RATE_SCALE = 1e18;
    uint256 private constant TEST_CAP_WAD = 5e14; // 5 bps per 8-hour interval

    function testRateIsZeroWhenMarkAndIndexTwapMatch() external view {
        require(math.rate(100_000e8, 100_000e8, TEST_CAP_WAD) == 0, "RATE_NOT_ZERO");
    }

    function testPositiveAndNegativePremiumUseLongPaysShortsConvention() external view {
        require(math.rate(100_001e8, 100_000e8, TEST_CAP_WAD) == int256(1e13), "POSITIVE_PREMIUM");
        require(math.rate(99_999e8, 100_000e8, TEST_CAP_WAD) == -int256(1e13), "NEGATIVE_PREMIUM");

        require(math.payment(int128(1e10), 100_000e8, int256(1e13)) > 0, "LONG_MUST_PAY");
        require(math.payment(-int128(1e10), 100_000e8, int256(1e13)) < 0, "SHORT_MUST_RECEIVE");
        require(math.payment(int128(1e10), 100_000e8, -int256(1e13)) < 0, "LONG_MUST_RECEIVE");
        require(math.payment(-int128(1e10), 100_000e8, -int256(1e13)) > 0, "SHORT_MUST_PAY");
    }

    function testPremiumRateClampsAtMarketCapInBothDirections() external view {
        require(math.rate(200_000e8, 100_000e8, TEST_CAP_WAD) == int256(TEST_CAP_WAD), "POSITIVE_CAP");
        require(math.rate(50_000e8, 100_000e8, TEST_CAP_WAD) == -int256(TEST_CAP_WAD), "NEGATIVE_CAP");
    }

    function testBitcoinFundingUsesSixDecimalUsdcUnits() external view {
        // 1 BTC × $100,000 × 0.05% = $50; 8-hour rate cap is not annualized.
        require(math.payment(int128(1e10), 100_000e8, int256(TEST_CAP_WAD)) == int256(50e6), "LONG_PAYMENT");
        require(math.payment(-int128(1e10), 100_000e8, int256(TEST_CAP_WAD)) == -int256(50e6), "SHORT_CREDIT");
    }

    function testPayerRoundsUpAndRecipientRoundsDown() external view {
        // A minimal notional at the hard-cap rate yields a sub-unit amount: payer rounds up, recipient down.
        // (Uses the 1e16 hard cap rather than a rate above it, which paymentUsdc correctly rejects.)
        int256 payer = math.payment(1, 1e8, int256(1e16));
        int256 recipient = math.payment(-1, 1e8, int256(1e16));
        require(payer == 1, "PAYER_ROUNDS_UP");
        require(recipient == 0, "RECIPIENT_ROUNDS_DOWN");
        require(payer + recipient >= 0, "ROUNDING_CREATED_CREDIT");
    }

    function testFuzzRateNeverExceedsMarketCap(uint128 mark, uint128 index, uint64 capSeed) external view {
        if (mark == 0 || index == 0) return;
        uint256 cap = uint256(capSeed) % (TEST_CAP_WAD + 1);
        if (cap == 0) return;
        int256 result = math.rate(mark, index, cap);
        require(result <= int256(cap) && result >= -int256(cap), "RATE_OVER_CAP");
    }

    function testFuzzOpposingFundingCashflowsDoNotCreateCredits(
        uint128 quantity,
        uint128 indexPrice,
        uint64 rateSeed
    ) external view {
        if (quantity == 0 || quantity > uint128(type(int128).max) || indexPrice == 0) return;
        uint256 product = uint256(quantity) * uint256(indexPrice);
        uint256 notional = product / 1e12 + (product % 1e12 == 0 ? 0 : 1);
        if (notional > 1_000_000e6) return;
        uint256 absoluteRate = uint256(rateSeed) % (TEST_CAP_WAD + 1);
        int256 rate = int256(absoluteRate);
        int256 longPayment = math.payment(int128(quantity), indexPrice, rate);
        int256 shortPayment = math.payment(-int128(quantity), indexPrice, rate);
        require(longPayment + shortPayment >= 0, "FUNDING_CREATED_CREDIT");
        require(longPayment + shortPayment <= 1, "FUNDING_ROUNDING_RESIDUAL");
    }

    uint256 private constant INDEX_SCALE = 1e30;

    function testAccrualOverFullIntervalEqualsRateTimesPrice() external view {
        // 8h interval, elapsed == interval -> increment == rate * indexPrice.
        int256 increment = math.accrual(int256(TEST_CAP_WAD), 100_000e8, 8 hours, 8 hours);
        require(increment == int256(TEST_CAP_WAD) * int256(uint256(100_000e8)), "FULL_INTERVAL");
        // Settling 1 BTC against that delta is the same $50 as a single-interval funding payment.
        require(math.settlement(int128(1e10), increment) == int256(50e6), "BTC_50_PAYMENT");
        require(math.settlement(-int128(1e10), increment) == -int256(50e6), "BTC_50_CREDIT");
    }

    function testAccrualIsProRataAndSigned() external view {
        int256 full = math.accrual(int256(TEST_CAP_WAD), 100_000e8, 8 hours, 8 hours);
        int256 half = math.accrual(int256(TEST_CAP_WAD), 100_000e8, 4 hours, 8 hours);
        require(half == full / 2, "HALF_INTERVAL");
        require(math.accrual(-int256(TEST_CAP_WAD), 100_000e8, 8 hours, 8 hours) == -full, "NEGATIVE_RATE");
        require(math.accrual(0, 100_000e8, 8 hours, 8 hours) == 0, "ZERO_RATE");
        require(math.accrual(int256(TEST_CAP_WAD), 100_000e8, 0, 8 hours) == 0, "ZERO_ELAPSED");
    }

    function testSettlementPayerRoundsUpRecipientRoundsDown() external view {
        // A half-unit delta rounds a payer up to 1 and a recipient down to 0.
        int256 delta = int256(INDEX_SCALE / 2);
        require(math.settlement(int128(1), delta) == 1, "PAYER_ROUNDS_UP");
        require(math.settlement(-int128(1), delta) == 0, "RECIPIENT_ROUNDS_DOWN");
    }

    function testSettlementSignConvention() external view {
        int256 delta = int256(uint256(1e26)); // positive accrued premium
        require(math.settlement(int128(1e10), delta) > 0, "LONG_PAYS");
        require(math.settlement(-int128(1e10), delta) < 0, "SHORT_RECEIVES");
        require(math.settlement(int128(1e10), -delta) < 0, "LONG_RECEIVES_ON_NEGATIVE");
        require(math.settlement(-int128(1e10), -delta) > 0, "SHORT_PAYS_ON_NEGATIVE");
        require(math.settlement(int128(0), delta) == 0, "ZERO_QUANTITY");
        require(math.settlement(int128(1e10), 0) == 0, "ZERO_DELTA");
    }

    function testFuzzSettlementOpposingQuantitiesNeverCreateCredit(uint128 quantity, uint96 deltaSeed) external view {
        if (quantity == 0 || quantity > uint128(type(int128).max)) return;
        int256 delta = int256(uint256(deltaSeed));
        if (delta == 0) return;
        int256 longPayment = math.settlement(int128(quantity), delta);
        int256 shortPayment = math.settlement(-int128(quantity), delta);
        require(longPayment + shortPayment >= 0, "SETTLEMENT_CREATED_CREDIT");
        require(longPayment + shortPayment <= 1, "SETTLEMENT_RESIDUAL");
    }
}
