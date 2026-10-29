// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {NexoraPolicyRegistry} from "../../NexoraPolicyRegistry.sol";
import {IPerpV2FillExecutor, IPerpV2MarketRegistry, IPerpV2Oracle} from "./IPerpV2.sol";
import {PerpV2Collateral} from "./PerpV2Collateral.sol";
import {PerpV2FundingMath} from "./PerpV2FundingMath.sol";
import {PerpV2InsuranceFund} from "./PerpV2InsuranceFund.sol";
import {PerpV2Math} from "./PerpV2Math.sol";

/// @notice Isolated position accounting and USDC settlement for matched signed orders.
/// @dev Fresh non-proxy testnet deployment. Peer-to-peer funding is enabled via a cumulative index;
///      forced liquidations settle against real signed counter-orders (no synthetic backstop).
contract PerpV2Clearinghouse is IPerpV2FillExecutor {
    struct Position {
        int128 quantity; // positive = long, negative = short; base units have 10 decimals
        uint128 marginUsdc; // six-decimal USDC base units
        uint256 entryValueRaw; // abs(quantity) * entry price; divide by 1e12 for USDC base units
    }

    struct MarketAccounting {
        uint128 longQuantity;
        uint128 shortQuantity;
        int256 signedEntryValueRaw; // long entry value minus short entry value
    }

    struct TradeUpdate {
        Position nextPosition;
        uint256 nextFreeCollateral;
        uint256 feeUsdc;
        uint256 insuranceCover;
        uint256 traderCollateralDelta; // positive only for profit; losses handled separately
        uint256 traderCollateralLoss;
        uint256 marginTopUp;
        uint256 riskIncreasingQuantity;
        int256 realizedPnl;
    }

    address public owner;
    address public riskGuardian;
    address public settlement;
    address public treasury;
    IPerpV2MarketRegistry public immutable marketRegistry;
    IPerpV2Oracle public immutable oracle;
    PerpV2Collateral public immutable collateral;
    PerpV2InsuranceFund public immutable insuranceFund;
    NexoraPolicyRegistry public immutable policyRegistry;

    uint16 public immutable insuranceFeeShareBps;
    bool public globalReduceOnly;
    uint256 public totalTraderCollateral;

    mapping(address trader => uint256 freeUsdc) public freeCollateral;
    mapping(address trader => mapping(bytes32 marketId => Position position)) public positions;
    mapping(bytes32 marketId => MarketAccounting accounting) public marketAccounting;
    uint256 private _entered = 1;

    // --- Funding state ---
    // Cumulative funding index per market, in per-base quote units (rate 1e18 * price 1e8). A position
    // settles signedQuantity * (index - snapshot) / 1e30 as USDC. Positive index growth = longs pay shorts.
    mapping(bytes32 marketId => int256 cumulativeIndex) public cumulativeFundingIndex;
    mapping(bytes32 marketId => uint64 lastPokeTime) public lastFundingTime;
    mapping(bytes32 marketId => int256 rateWad) public lastFundingRateWad;
    mapping(bytes32 marketId => uint256 markCumulative) private markCumAnchor;
    mapping(bytes32 marketId => uint256 indexCumulative) private indexCumAnchor;
    // Custody surplus already debited from payers but not yet credited to recipients. Never a trader claim.
    mapping(bytes32 marketId => uint256 collected) public fundingCollected;
    mapping(address trader => mapping(bytes32 marketId => int256 snapshot)) public lastFundingIndex;

    event SettlementSet(address indexed settlement);
    event TreasurySet(address indexed previousTreasury, address indexed newTreasury);
    event GlobalReduceOnlySet(bool enabled);
    event MarginDeposited(address indexed trader, uint256 amount);
    event MarginWithdrawn(address indexed trader, uint256 amount);
    event PositionMarginAdded(address indexed trader, bytes32 indexed marketId, uint256 amount);
    event PositionMarginRemoved(address indexed trader, bytes32 indexed marketId, uint256 amount);
    event PositionUpdated(
        address indexed trader, bytes32 indexed marketId, int128 quantity, uint128 marginUsdc, uint256 entryValueRaw
    );
    event FillSettled(
        address indexed traderA,
        address indexed traderB,
        bytes32 indexed marketId,
        bool aIsBuy,
        uint128 quantity,
        uint128 executionPrice,
        int256 realizedPnlA,
        int256 realizedPnlB,
        uint256 feeA,
        uint256 feeB
    );
    event FeeDistributed(bytes32 indexed marketId, uint256 insuranceAmount, uint256 treasuryAmount);
    event LiquidationSettled(
        address indexed liquidatee,
        address indexed liquidator,
        bytes32 indexed marketId,
        uint128 quantity,
        uint128 executionPrice,
        uint128 markPrice,
        int256 preLiquidationEquity,
        uint256 maintenanceRequirement,
        uint256 penalty,
        uint256 liquidatorReward
    );
    event FundingIndexUpdated(bytes32 indexed marketId, int256 rateWad, int256 cumulativeIndex, uint64 timestamp);
    event FundingSettled(address indexed trader, bytes32 indexed marketId, int256 paymentUsdc, uint128 newMargin);
    event FundingSurplusSwept(bytes32 indexed marketId, uint256 amount);

    error Unauthorized();
    error ZeroAddress();
    error ZeroAmount();
    error InvalidWiring();
    error ReentrantCall();
    error InvalidToken();
    error MarketNotEnabled();
    error PositionWouldIncrease();
    error PositionLimitExceeded();
    error OpenInterestLimitExceeded();
    error InsufficientFreeCollateral();
    error InsufficientPositionMargin();
    error PositionBelowInitialMargin();
    error PositionBelowMaintenance();
    error InvalidQuantity();
    error MarketExposureMismatch();
    error InvalidFee();
    error InvalidLiquidation();
    error NotLiquidatable();
    error FundingIntervalNotElapsed();

    constructor(
        address owner_,
        address riskGuardian_,
        address treasury_,
        address registry_,
        address oracle_,
        address collateral_,
        address insuranceFund_,
        address policyRegistry_,
        uint16 insuranceFeeShareBps_
    ) {
        if (owner_ == address(0) || riskGuardian_ == address(0) || treasury_ == address(0)) {
            revert ZeroAddress();
        }
        if (
            registry_.code.length == 0 || oracle_.code.length == 0 || collateral_.code.length == 0
                || insuranceFund_.code.length == 0
        ) revert InvalidWiring();
        if (policyRegistry_ != address(0) && policyRegistry_.code.length == 0) revert InvalidWiring();
        if (insuranceFeeShareBps_ > 10_000) revert InvalidFee();

        owner = owner_;
        riskGuardian = riskGuardian_;
        treasury = treasury_;
        marketRegistry = IPerpV2MarketRegistry(registry_);
        oracle = IPerpV2Oracle(oracle_);
        collateral = PerpV2Collateral(collateral_);
        insuranceFund = PerpV2InsuranceFund(insuranceFund_);
        policyRegistry = NexoraPolicyRegistry(policyRegistry_);
        insuranceFeeShareBps = insuranceFeeShareBps_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier nonReentrant() {
        if (_entered != 1) revert ReentrantCall();
        _entered = 2;
        _;
        _entered = 1;
    }

    function setSettlement(address settlement_) external onlyOwner {
        if (settlement != address(0) || settlement_.code.length == 0) revert InvalidWiring();
        settlement = settlement_;
        emit SettlementSet(settlement_);
    }

    function setTreasury(address treasury_) external onlyOwner {
        if (treasury_ == address(0)) revert ZeroAddress();
        emit TreasurySet(treasury, treasury_);
        treasury = treasury_;
    }

    function setGlobalReduceOnly(bool enabled) external {
        if (msg.sender != owner && msg.sender != riskGuardian) revert Unauthorized();
        if (msg.sender == riskGuardian && !enabled) revert Unauthorized();
        globalReduceOnly = enabled;
        emit GlobalReduceOnlySet(enabled);
    }

    function depositMargin(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        collateral.depositFor(msg.sender, amount);
        freeCollateral[msg.sender] += amount;
        totalTraderCollateral += amount;
        emit MarginDeposited(msg.sender, amount);
    }

    /// @notice Withdraw only free collateral. Position margin stays locked independently.
    function withdrawMargin(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 free = freeCollateral[msg.sender];
        if (free < amount) revert InsufficientFreeCollateral();
        freeCollateral[msg.sender] = free - amount;
        totalTraderCollateral -= amount;
        collateral.withdrawTo(msg.sender, amount);
        emit MarginWithdrawn(msg.sender, amount);
    }

    function addPositionMargin(bytes32 marketId, uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        Position storage position = positions[msg.sender][marketId];
        if (position.quantity == 0) revert InvalidQuantity();
        _settleFunding(msg.sender, marketId);
        uint256 free = freeCollateral[msg.sender];
        if (free < amount) revert InsufficientFreeCollateral();
        uint256 nextMargin = uint256(position.marginUsdc) + amount;
        if (nextMargin > type(uint128).max) revert InvalidQuantity();
        freeCollateral[msg.sender] = free - amount;
        position.marginUsdc = uint128(nextMargin);
        emit PositionMarginAdded(msg.sender, marketId, amount);
        emit PositionUpdated(msg.sender, marketId, position.quantity, position.marginUsdc, position.entryValueRaw);
    }

    function removePositionMargin(bytes32 marketId, uint128 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        Position storage position = positions[msg.sender][marketId];
        if (position.quantity == 0) revert InsufficientPositionMargin();
        _settleFunding(msg.sender, marketId);
        if (amount > position.marginUsdc) revert InsufficientPositionMargin();
        (uint128 markPrice,) = oracle.getPrice(marketId);
        uint128 nextMargin = position.marginUsdc - amount;
        int256 equity = int256(uint256(nextMargin))
            + PerpV2Math.unrealizedPnlUsdc(position.quantity, position.entryValueRaw, markPrice);
        uint256 notional = PerpV2Math.notionalUsdc(_abs128(position.quantity), markPrice);
        IPerpV2MarketRegistry.MarketConfig memory config = marketRegistry.getMarket(marketId);
        uint256 required = PerpV2Math.marginRequirement(notional, config.initialMarginBps);
        if (equity < int256(required)) revert PositionBelowInitialMargin();
        position.marginUsdc = nextMargin;
        freeCollateral[msg.sender] += amount;
        emit PositionMarginRemoved(msg.sender, marketId, amount);
        emit PositionUpdated(msg.sender, marketId, position.quantity, nextMargin, position.entryValueRaw);
    }

    function accountEquity(address trader, bytes32 marketId) external view returns (int256) {
        Position memory position = positions[trader][marketId];
        if (position.quantity == 0) return int256(freeCollateral[trader]);
        (uint128 markPrice,) = oracle.getPrice(marketId);
        // Fold in funding accrued-but-not-yet-settled: a pending payer owes it, a pending recipient is due it.
        return int256(uint256(position.marginUsdc))
            + PerpV2Math.unrealizedPnlUsdc(position.quantity, position.entryValueRaw, markPrice)
            - pendingFunding(trader, marketId);
    }

    /// @notice Funding owed (positive) or due (negative) for a position since its last settlement, in USDC base units.
    function pendingFunding(address trader, bytes32 marketId) public view returns (int256) {
        Position memory position = positions[trader][marketId];
        if (position.quantity == 0) return 0;
        int256 delta = cumulativeFundingIndex[marketId] - lastFundingIndex[trader][marketId];
        return PerpV2FundingMath.settlementUsdc(position.quantity, delta);
    }

    function maintenanceRequirement(address trader, bytes32 marketId) external view returns (uint256) {
        Position memory position = positions[trader][marketId];
        if (position.quantity == 0) return 0;
        IPerpV2MarketRegistry.MarketConfig memory config = marketRegistry.getMarket(marketId);
        (uint128 markPrice,) = oracle.getPrice(marketId);
        uint256 notional = PerpV2Math.notionalUsdc(_abs128(position.quantity), markPrice);
        return PerpV2Math.marginRequirement(notional, config.maintenanceMarginBps);
    }

    /// @notice Backing check for monitoring and invariant tests; insurance reserve is reported separately.
    function collateralAccounting() external view returns (uint256 heldUsdc, uint256 traderClaimsUsdc, bool solvent) {
        heldUsdc = collateral.usdc().balanceOf(address(collateral));
        traderClaimsUsdc = totalTraderCollateral;
        solvent = heldUsdc >= traderClaimsUsdc;
    }

    /// @notice Advance a market's cumulative funding index. Permissionless; gated by the configured interval.
    /// @dev Reverts on a stale oracle (funding pauses) and re-anchors idle markets without accruing.
    function pokeFunding(bytes32 marketId) external nonReentrant {
        IPerpV2MarketRegistry.MarketConfig memory config = marketRegistry.getMarket(marketId);
        if (!config.listed) revert MarketNotEnabled();
        uint64 nowTs = uint64(block.timestamp);
        uint64 last = lastFundingTime[marketId];

        if (last == 0) {
            (markCumAnchor[marketId],) = oracle.markCumulativeNow(marketId);
            (indexCumAnchor[marketId],) = oracle.indexCumulativeNow(marketId);
            lastFundingTime[marketId] = nowTs;
            return;
        }

        uint64 elapsed = nowTs - last;
        if (elapsed < config.fundingIntervalSeconds) revert FundingIntervalNotElapsed();

        // Risk-increasing funding requires a fresh oracle; a stale report reverts here and pauses accrual.
        oracle.getPrice(marketId);
        oracle.getIndexPrice(marketId);
        (uint256 markCumNow,) = oracle.markCumulativeNow(marketId);
        (uint256 indexCumNow,) = oracle.indexCumulativeNow(marketId);

        MarketAccounting memory accounting = marketAccounting[marketId];
        if (accounting.longQuantity == 0) {
            // Idle market: re-anchor so the index does not drift while there is no open interest.
            markCumAnchor[marketId] = markCumNow;
            indexCumAnchor[marketId] = indexCumNow;
            lastFundingTime[marketId] = nowTs;
            lastFundingRateWad[marketId] = 0;
            emit FundingIndexUpdated(marketId, 0, cumulativeFundingIndex[marketId], nowTs);
            return;
        }

        uint256 markTwap = (markCumNow - markCumAnchor[marketId]) / elapsed;
        uint256 indexTwap = (indexCumNow - indexCumAnchor[marketId]) / elapsed;
        int256 rate = PerpV2FundingMath.rateWad(uint128(markTwap), uint128(indexTwap), uint256(config.fundingRateCapWad));
        int256 increment =
            PerpV2FundingMath.accrualIncrement(rate, uint128(indexTwap), elapsed, config.fundingIntervalSeconds);
        cumulativeFundingIndex[marketId] += increment;
        lastFundingRateWad[marketId] = rate;
        markCumAnchor[marketId] = markCumNow;
        indexCumAnchor[marketId] = indexCumNow;
        lastFundingTime[marketId] = nowTs;
        emit FundingIndexUpdated(marketId, rate, cumulativeFundingIndex[marketId], nowTs);
    }

    /// @notice Sweep accumulated funding rounding dust to the insurance fund. It was never a trader claim.
    function sweepFundingSurplus(bytes32 marketId) external onlyOwner {
        uint256 amount = fundingCollected[marketId];
        if (amount == 0) revert ZeroAmount();
        fundingCollected[marketId] = 0;
        collateral.pay(address(insuranceFund), amount, keccak256("PERP_V2_FUNDING_DUST"));
        insuranceFund.recordProtocolIncome(amount, keccak256("PERP_V2_FUNDING_DUST"));
        emit FundingSurplusSwept(marketId, amount);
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
    ) external override nonReentrant {
        if (msg.sender != settlement || settlement == address(0)) revert Unauthorized();
        if (traderA == address(0) || traderB == address(0) || traderA == traderB) revert ZeroAddress();
        if (quantity == 0 || executionPrice == 0) revert InvalidQuantity();

        IPerpV2MarketRegistry.MarketConfig memory config = marketRegistry.getMarket(marketId);
        if (!config.listed || (!config.enabled && !config.reduceOnly)) revert MarketNotEnabled();
        if (tradeFeeBps != config.tradeFeeBps) revert InvalidFee();
        (uint128 referencePrice, uint64 observedAt) = oracle.getPriceUnchecked(marketId);
        if (referencePrice == 0) revert MarketNotEnabled();
        uint256 deviation = executionPrice > referencePrice
            ? uint256(executionPrice - referencePrice)
            : uint256(referencePrice - executionPrice);
        if (deviation * 10_000 > uint256(referencePrice) * config.maxExecutionDeviationBps) {
            revert MarketNotEnabled();
        }
        if (observedAt == 0) revert MarketNotEnabled();

        // Realize accrued funding on both existing positions before the trade changes them.
        _settleFundingPair(traderA, traderB, marketId);

        TradeUpdate memory updateA = _previewTrade(
            traderA,
            marketId,
            aIsBuy,
            quantity,
            executionPrice,
            tradeFeeBps,
            marketReduceOnly || globalReduceOnly || aReduceOnly,
            config
        );
        TradeUpdate memory updateB = _previewTrade(
            traderB,
            marketId,
            !aIsBuy,
            quantity,
            executionPrice,
            tradeFeeBps,
            marketReduceOnly || globalReduceOnly || bReduceOnly,
            config
        );
        if (updateA.riskIncreasingQuantity != 0 || updateB.riskIncreasingQuantity != 0) {
            // New exposure requires a fresh oracle. Pure reductions remain available
            // during an oracle outage using the last accepted reference and signed limits.
            oracle.getPrice(marketId);
        }

        _applyUpdate(traderA, marketId, updateA);
        _applyUpdate(traderB, marketId, updateB);

        MarketAccounting memory accounting = marketAccounting[marketId];
        if (accounting.longQuantity != accounting.shortQuantity) revert MarketExposureMismatch();
        if (updateA.riskIncreasingQuantity != 0 || updateB.riskIncreasingQuantity != 0) {
            (uint128 markPrice,) = oracle.getPrice(marketId);
            uint256 openInterest = PerpV2Math.notionalUsdc(accounting.longQuantity, markPrice);
            if (openInterest > config.maxOpenInterestUsdc) revert OpenInterestLimitExceeded();
        }

        _distributeFees(marketId, updateA.feeUsdc + updateB.feeUsdc, keccak256("PERP_V2_FEE"));

        if (updateA.insuranceCover != 0) insuranceFund.coverShortfall(marketId, updateA.insuranceCover);
        if (updateB.insuranceCover != 0) insuranceFund.coverShortfall(marketId, updateB.insuranceCover);

        emit FillSettled(
            traderA,
            traderB,
            marketId,
            aIsBuy,
            quantity,
            executionPrice,
            updateA.realizedPnl,
            updateB.realizedPnl,
            updateA.feeUsdc,
            updateB.feeUsdc
        );
    }

    /// @notice Fully closes an objectively liquidatable isolated position against a signed real counterparty.
    /// @dev No synthetic fill or backstop liquidity is created. Partial liquidation is deferred.
    function settleLiquidationFill(
        address liquidatee,
        address liquidator,
        bytes32 marketId,
        bool liquidatorIsBuy,
        uint128 quantity,
        uint128 executionPrice,
        uint16 tradeFeeBps,
        uint16 liquidationPenaltyBps,
        bool liquidatorReduceOnly
    ) external override nonReentrant {
        if (msg.sender != settlement || settlement == address(0)) revert Unauthorized();
        if (liquidatee == address(0) || liquidator == address(0) || liquidatee == liquidator) {
            revert InvalidLiquidation();
        }
        if (quantity == 0 || executionPrice == 0) revert InvalidQuantity();

        // Realize funding first so liquidation eligibility reflects funding-driven equity changes.
        _settleFundingPair(liquidatee, liquidator, marketId);

        IPerpV2MarketRegistry.MarketConfig memory config = marketRegistry.getMarket(marketId);
        if (!config.listed || tradeFeeBps != config.tradeFeeBps) revert MarketNotEnabled();
        if (liquidationPenaltyBps != config.liquidationPenaltyBps) revert InvalidFee();
        (uint128 markPrice,) = oracle.getPrice(marketId);
        uint256 executionDeviation =
            executionPrice > markPrice ? uint256(executionPrice - markPrice) : uint256(markPrice - executionPrice);
        if (executionDeviation * 10_000 > uint256(markPrice) * config.maxExecutionDeviationBps) {
            revert MarketNotEnabled();
        }

        Position memory liquidateePosition = positions[liquidatee][marketId];
        if (liquidateePosition.quantity == 0 || _abs128(liquidateePosition.quantity) != quantity) {
            revert InvalidLiquidation();
        }
        bool liquidateeIsLong = liquidateePosition.quantity > 0;
        bool liquidateeIsBuy = !liquidateeIsLong;
        if (liquidatorIsBuy == liquidateeIsBuy) revert InvalidLiquidation();

        uint256 markedNotional = PerpV2Math.notionalUsdc(quantity, markPrice);
        uint256 maintenance = PerpV2Math.marginRequirement(markedNotional, config.maintenanceMarginBps);
        int256 equity = int256(uint256(liquidateePosition.marginUsdc))
            + PerpV2Math.unrealizedPnlUsdc(liquidateePosition.quantity, liquidateePosition.entryValueRaw, markPrice);
        uint256 estimatedCloseFee = PerpV2Math.feeUsdc(markedNotional, tradeFeeBps);
        if (equity > int256(maintenance + estimatedCloseFee)) revert NotLiquidatable();

        TradeUpdate memory targetUpdate = _previewTrade(
            liquidatee,
            marketId,
            liquidateeIsBuy,
            quantity,
            executionPrice,
            0, // A liquidatee is not charged a second taker fee on forced closure.
            true,
            config
        );
        if (targetUpdate.nextPosition.quantity != 0) revert InvalidLiquidation();
        TradeUpdate memory liquidatorUpdate = _previewTrade(
            liquidator, marketId, liquidatorIsBuy, quantity, executionPrice, tradeFeeBps, liquidatorReduceOnly, config
        );

        // Charge the bounded penalty only against value released by this position.
        // The penalty is capped, so it can never pull unrelated free collateral from the target.
        uint256 priorTargetFree = freeCollateral[liquidatee];
        uint256 positionProceeds =
            targetUpdate.nextFreeCollateral > priorTargetFree ? targetUpdate.nextFreeCollateral - priorTargetFree : 0;
        uint256 requestedPenalty = PerpV2Math.feeUsdc(markedNotional, liquidationPenaltyBps);
        uint256 penalty = requestedPenalty < positionProceeds ? requestedPenalty : positionProceeds;
        uint256 liquidatorReward = penalty / 2;
        uint256 insurancePenalty = penalty - liquidatorReward;
        targetUpdate.nextFreeCollateral -= penalty;
        liquidatorUpdate.nextFreeCollateral += liquidatorReward;

        _applyUpdate(liquidatee, marketId, targetUpdate);
        _applyUpdate(liquidator, marketId, liquidatorUpdate);

        MarketAccounting memory accounting = marketAccounting[marketId];
        if (accounting.longQuantity != accounting.shortQuantity) revert MarketExposureMismatch();

        _distributeFees(marketId, liquidatorUpdate.feeUsdc, keccak256("PERP_V2_LIQUIDATION_FEE"));
        if (targetUpdate.insuranceCover != 0) insuranceFund.coverShortfall(marketId, targetUpdate.insuranceCover);
        if (liquidatorUpdate.insuranceCover != 0) {
            insuranceFund.coverShortfall(marketId, liquidatorUpdate.insuranceCover);
        }
        if (insurancePenalty != 0) {
            collateral.pay(address(insuranceFund), insurancePenalty, keccak256("PERP_V2_LIQUIDATION_PENALTY"));
            insuranceFund.recordProtocolIncome(insurancePenalty, keccak256("PERP_V2_LIQUIDATION_PENALTY"));
            totalTraderCollateral -= insurancePenalty;
        }

        emit LiquidationSettled(
            liquidatee,
            liquidator,
            marketId,
            quantity,
            executionPrice,
            markPrice,
            equity,
            maintenance,
            penalty,
            liquidatorReward
        );
    }

    function aggregateUnrealizedPnl(bytes32 marketId) external view returns (int256) {
        MarketAccounting memory accounting = marketAccounting[marketId];
        if (accounting.longQuantity != accounting.shortQuantity) revert MarketExposureMismatch();
        // Equal opposing quantity cancels the mark-price term. This is the exact
        // aggregate cost-basis remainder before per-position USDC rounding.
        if (accounting.signedEntryValueRaw >= 0) {
            return -int256(accounting.signedEntryValueRaw / 1e12);
        }
        uint256 positiveRaw = uint256(-accounting.signedEntryValueRaw);
        uint256 roundedUp = positiveRaw / 1e12 + (positiveRaw % 1e12 == 0 ? 0 : 1);
        return int256(roundedUp);
    }

    /// @dev Settles the payer side first so a matched recipient can draw from the freshly funded pool.
    function _settleFundingPair(address a, address b, bytes32 marketId) private {
        if (pendingFunding(a, marketId) >= pendingFunding(b, marketId)) {
            _settleFunding(a, marketId);
            _settleFunding(b, marketId);
        } else {
            _settleFunding(b, marketId);
            _settleFunding(a, marketId);
        }
    }

    /// @dev Realizes a position's accrued funding into its isolated margin. Payers fund a per-market
    ///      surplus pool that recipients draw from; a recipient ahead of its payers is covered by insurance.
    ///      Zero-sum across a matched book within one-unit rounding dust, which accrues to the pool.
    function _settleFunding(address trader, bytes32 marketId) private {
        Position storage position = positions[trader][marketId];
        int256 cumulative = cumulativeFundingIndex[marketId];
        if (position.quantity == 0) {
            lastFundingIndex[trader][marketId] = cumulative;
            return;
        }
        int256 delta = cumulative - lastFundingIndex[trader][marketId];
        if (delta == 0) return;
        int256 payment = PerpV2FundingMath.settlementUsdc(position.quantity, delta);
        lastFundingIndex[trader][marketId] = cumulative;
        if (payment > 0) {
            // Funding can consume at most this position's margin; any excess is a shortfall that leaves the
            // position liquidatable rather than reaching into unrelated free collateral.
            uint256 owed = uint256(payment);
            uint256 pay = owed <= position.marginUsdc ? owed : position.marginUsdc;
            position.marginUsdc -= uint128(pay);
            totalTraderCollateral -= pay;
            fundingCollected[marketId] += pay;
            emit FundingSettled(trader, marketId, payment, position.marginUsdc);
        } else {
            uint256 due = uint256(-payment);
            uint256 pool = fundingCollected[marketId];
            uint256 fromPool = due <= pool ? due : pool;
            uint256 shortfall = due - fromPool;
            fundingCollected[marketId] = pool - fromPool;
            uint256 nextMargin = uint256(position.marginUsdc) + due;
            if (nextMargin > type(uint128).max) revert InvalidQuantity();
            position.marginUsdc = uint128(nextMargin);
            totalTraderCollateral += due;
            emit FundingSettled(trader, marketId, payment, position.marginUsdc);
            if (shortfall != 0) insuranceFund.coverShortfall(marketId, shortfall);
        }
    }

    function _previewTrade(
        address trader,
        bytes32 marketId,
        bool isBuy,
        uint128 quantity,
        uint128 executionPrice,
        uint16 feeBps,
        bool reduceOnly,
        IPerpV2MarketRegistry.MarketConfig memory config
    ) private returns (TradeUpdate memory update) {
        Position memory oldPosition = positions[trader][marketId];
        int256 oldQuantity = int256(oldPosition.quantity);
        int256 signedDelta = isBuy ? int256(uint256(quantity)) : -int256(uint256(quantity));
        int256 nextQuantity = oldQuantity + signedDelta;
        if (nextQuantity > type(int128).max || nextQuantity < type(int128).min) revert InvalidQuantity();
        uint256 oldAbs = _absInt256(oldQuantity);
        uint256 nextAbs = _absInt256(nextQuantity);
        bool riskIncreasing = oldQuantity == 0 || _sameSign(oldQuantity, signedDelta) || uint256(quantity) > oldAbs;
        uint256 riskQty;
        if (riskIncreasing) {
            if (oldQuantity == 0 || _sameSign(oldQuantity, signedDelta)) {
                riskQty = quantity;
            } else if (uint256(quantity) > oldAbs) {
                riskQty = uint256(quantity) - oldAbs;
            }
        }
        if (reduceOnly && (riskIncreasing || nextAbs >= oldAbs)) revert PositionWouldIncrease();
        if (riskIncreasing && (!config.enabled || config.reduceOnly || globalReduceOnly)) revert MarketNotEnabled();

        uint128 newEntryPrice = executionPrice;
        uint256 newEntryValueRaw;
        uint256 newMargin = oldPosition.marginUsdc;
        uint256 free = freeCollateral[trader];
        uint256 releasedMargin;
        int256 realized;
        uint256 insuranceCover;

        if (oldQuantity == 0 || _sameSign(oldQuantity, signedDelta)) {
            uint256 addedValueRaw = uint256(quantity) * executionPrice;
            newEntryValueRaw = oldPosition.entryValueRaw + addedValueRaw;
            // If adding to a position, entry value remains exact; no average-price rounding.
            newMargin = oldPosition.marginUsdc;
        } else {
            uint256 closedQuantity = quantity < oldAbs ? quantity : oldAbs;
            uint256 closedEntryValue = closedQuantity == oldAbs
                ? oldPosition.entryValueRaw
                : oldPosition.entryValueRaw * closedQuantity / oldAbs;
            uint256 released = closedQuantity == oldAbs
                ? oldPosition.marginUsdc
                : uint256(oldPosition.marginUsdc) * closedQuantity / oldAbs;
            releasedMargin = released;
            realized =
                PerpV2Math.realizedPnlUsdc(oldQuantity > 0, uint128(closedQuantity), closedEntryValue, executionPrice);
            update.realizedPnl = realized;
            uint256 remainderQuantity = uint256(quantity) - closedQuantity;
            if (remainderQuantity == 0) {
                newEntryValueRaw = oldPosition.entryValueRaw - closedEntryValue;
                newMargin = uint256(oldPosition.marginUsdc) - released;
            } else {
                newEntryValueRaw = remainderQuantity * executionPrice;
                newMargin = 0;
            }

            if (realized >= 0) {
                free += released + uint256(realized);
                update.traderCollateralDelta = uint256(realized);
            } else {
                uint256 loss = uint256(-realized);
                free += released > loss ? released - loss : 0;
                uint256 collateralLoss = loss < oldPosition.marginUsdc ? loss : oldPosition.marginUsdc;
                update.traderCollateralLoss = collateralLoss;
                uint256 uncovered = loss > oldPosition.marginUsdc ? loss - oldPosition.marginUsdc : 0;
                insuranceCover = uncovered;

                uint256 lossBeyondReleased = loss > released ? loss - released : 0;
                uint256 remainingMargin = uint256(oldPosition.marginUsdc) - released;
                uint256 remainingLoss = lossBeyondReleased < remainingMargin ? lossBeyondReleased : remainingMargin;
                newMargin = remainingMargin - remainingLoss;
            }
        }

        int128 nextSignedQuantity = int128(nextQuantity);
        if (nextSignedQuantity == 0) {
            newEntryValueRaw = 0;
            newMargin = 0;
        } else if (oldQuantity == 0 || !_sameSign(oldQuantity, nextQuantity)) {
            // New position after a full close/flip is entered at execution price.
            uint256 newQty = nextAbs;
            newEntryValueRaw = newQty * newEntryPrice;
            if (oldQuantity != 0) newMargin = 0;
        }

        uint256 fee = PerpV2Math.feeUsdc(PerpV2Math.notionalUsdc(quantity, executionPrice), feeBps);
        if (riskIncreasing) {
            (uint128 markPrice,) = oracle.getPrice(marketId);
            uint256 markNotional = PerpV2Math.notionalUsdc(uint128(nextAbs), markPrice);
            if (markNotional > config.maxPositionNotionalUsdc) revert PositionLimitExceeded();
            uint256 requiredMargin = PerpV2Math.marginRequirement(markNotional, config.initialMarginBps);
            if (newMargin < requiredMargin) {
                update.marginTopUp = requiredMargin - newMargin;
                newMargin = requiredMargin;
            }
            if (free < update.marginTopUp) revert InsufficientFreeCollateral();
            free -= update.marginTopUp;

            if (policyRegistry != NexoraPolicyRegistry(address(0)) && policyRegistry.isAgentActive(trader)) {
                // Nexora's existing transaction/daily caps represent trading notional,
                // not only the initial margin posted for that notional.
                uint256 policyAmount = PerpV2Math.notionalUsdc(uint128(riskQty), executionPrice);
                policyRegistry.recordSpendV2(trader, address(this), address(this), policyAmount, marketId, 1);
            }
            update.riskIncreasingQuantity = riskQty;
        }

        if (free < fee) revert InsufficientFreeCollateral();
        free -= fee;
        update.feeUsdc = fee;
        update.nextFreeCollateral = free;
        update.nextPosition =
            Position({quantity: nextSignedQuantity, marginUsdc: uint128(newMargin), entryValueRaw: newEntryValueRaw});
        update.insuranceCover = insuranceCover;
    }

    function _applyUpdate(address trader, bytes32 marketId, TradeUpdate memory update) private {
        Position memory oldPosition = positions[trader][marketId];
        MarketAccounting storage accounting = marketAccounting[marketId];
        accounting.signedEntryValueRaw -= _signedEntryValue(oldPosition);
        accounting.signedEntryValueRaw += _signedEntryValue(update.nextPosition);

        uint256 oldLong = oldPosition.quantity > 0 ? uint256(uint128(oldPosition.quantity)) : 0;
        uint256 oldShort = oldPosition.quantity < 0 ? _absInt256(int256(oldPosition.quantity)) : 0;
        uint256 newLong = update.nextPosition.quantity > 0 ? uint256(uint128(update.nextPosition.quantity)) : 0;
        uint256 newShort = update.nextPosition.quantity < 0 ? _absInt256(int256(update.nextPosition.quantity)) : 0;

        uint256 nextLongQuantity = uint256(accounting.longQuantity) - oldLong + newLong;
        uint256 nextShortQuantity = uint256(accounting.shortQuantity) - oldShort + newShort;
        if (nextLongQuantity > type(uint128).max || nextShortQuantity > type(uint128).max) {
            revert InvalidQuantity();
        }
        accounting.longQuantity = uint128(nextLongQuantity);
        accounting.shortQuantity = uint128(nextShortQuantity);
        positions[trader][marketId] = update.nextPosition;
        freeCollateral[trader] = update.nextFreeCollateral;

        if (update.traderCollateralDelta != 0) totalTraderCollateral += update.traderCollateralDelta;
        if (update.traderCollateralLoss != 0) totalTraderCollateral -= update.traderCollateralLoss;

        emit PositionUpdated(
            trader,
            marketId,
            update.nextPosition.quantity,
            update.nextPosition.marginUsdc,
            update.nextPosition.entryValueRaw
        );
    }

    function _distributeFees(bytes32 marketId, uint256 totalFee, bytes32 reason) private {
        if (totalFee == 0) return;
        uint256 insuranceAmount = totalFee * insuranceFeeShareBps / 10_000;
        uint256 treasuryAmount = totalFee - insuranceAmount;
        if (insuranceAmount != 0) {
            collateral.pay(address(insuranceFund), insuranceAmount, reason);
            insuranceFund.recordProtocolIncome(insuranceAmount, reason);
        }
        if (treasuryAmount != 0) collateral.pay(treasury, treasuryAmount, reason);
        totalTraderCollateral -= totalFee;
        emit FeeDistributed(marketId, insuranceAmount, treasuryAmount);
    }

    function _signedEntryValue(Position memory position) private pure returns (int256) {
        if (position.quantity > 0) return int256(position.entryValueRaw);
        if (position.quantity < 0) return -int256(position.entryValueRaw);
        return 0;
    }

    function _abs128(int128 value) private pure returns (uint128) {
        if (value == type(int128).min) revert InvalidQuantity();
        return uint128(value < 0 ? -value : value);
    }

    function _absInt256(int256 value) private pure returns (uint256) {
        if (value == type(int256).min) revert InvalidQuantity();
        return uint256(value < 0 ? -value : value);
    }

    function _sameSign(int256 a, int256 b) private pure returns (bool) {
        return (a > 0 && b > 0) || (a < 0 && b < 0);
    }
}
