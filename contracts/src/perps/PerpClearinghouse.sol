// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";
import {NexoraPolicyRegistry} from "../NexoraPolicyRegistry.sol";
import {PerpMath} from "./PerpMath.sol";
import {PerpOracle} from "./PerpOracle.sol";
import {PerpReceiptRegistry} from "./PerpReceiptRegistry.sol";
import {PerpTokenTransfers} from "./PerpTokenTransfers.sol";
import {PerpVault} from "./PerpVault.sol";
import {NexoraUpgradeable} from "../proxy/NexoraUpgradeable.sol";

contract PerpClearinghouse is NexoraUpgradeable {
    using PerpMath for uint256;
    using PerpTokenTransfers for IERC20;

    uint256 public constant MAX_ORDER_SLIPPAGE_BPS = 200;

    struct MarketConfig {
        bool enabled;
        uint256 maxLeverageBps;
        uint256 maintenanceBps;
    }

    struct Position {
        bool isOpen;
        bool isLong;
        uint256 marginUsdc;
        uint256 notionalUsdc;
        uint256 entryPrice;
        uint256 openedAt;
    }

    IERC20 public usdc;
    address public treasury;
    PerpOracle public oracle;
    NexoraPolicyRegistry public policyRegistry;
    PerpVault public vault;
    PerpReceiptRegistry public receipts;

    uint256 public openCloseFeeBps = 5; // 0.05%
    uint256 public vaultFeeShareBps = 4_000; // 40%
    uint256 public liquidationPenaltyBps = 100; // 1%
    uint256 public insuranceFund;

    mapping(bytes32 => MarketConfig) public marketConfigs;
    mapping(address => uint256) public marginBalance;
    mapping(address => mapping(bytes32 => Position)) public positions;

    event MarketConfigured(bytes32 indexed marketId, uint256 maxLeverageBps, uint256 maintenanceBps, bool enabled);
    event MarginDeposited(address indexed trader, uint256 amount);
    event MarginWithdrawn(address indexed trader, uint256 amount);
    event PositionOpened(
        address indexed trader,
        bytes32 indexed marketId,
        bool isLong,
        uint256 marginUsdc,
        uint256 notionalUsdc,
        uint256 entryPrice
    );
    event PositionClosed(
        address indexed trader,
        bytes32 indexed marketId,
        int256 pnlUsdc,
        uint256 closePrice,
        uint256 closingFee
    );
    event PositionLiquidated(
        address indexed trader,
        bytes32 indexed marketId,
        address indexed liquidator,
        int256 equityUsdc,
        uint256 penalty
    );
    event FeeRouted(uint256 totalFee, uint256 treasuryFee, uint256 vaultFee);

    error MarketDisabled();
    error ZeroAmount();
    error InvalidLeverage();
    error PositionAlreadyOpen();
    error PositionNotOpen();
    error InsufficientMargin();
    error SlippageExceeded();
    error NotLiquidatable();
    error TransferFailed();
    error InvalidSlippage();
    error InvalidMarketConfig();

    function initialize(
        address initialOwner,
        address usdc_,
        address oracle_,
        address policyRegistry_,
        address vault_,
        address receipts_,
        address treasury_
    ) external {
        __Nexora_init(initialOwner);
        usdc = IERC20(usdc_);
        oracle = PerpOracle(oracle_);
        policyRegistry = NexoraPolicyRegistry(policyRegistry_);
        vault = PerpVault(vault_);
        receipts = PerpReceiptRegistry(receipts_);
        treasury = treasury_;
        openCloseFeeBps = 5;
        vaultFeeShareBps = 4_000;
        liquidationPenaltyBps = 100;
    }

    function configureMarket(bytes32 marketId, uint256 maxLeverageBps, uint256 maintenanceBps, bool enabled)
        external
        onlyOwner
    {
        if (maxLeverageBps < 10_000 || maxLeverageBps > 1_000_000 || maintenanceBps == 0 || maintenanceBps >= 10_000) {
            revert InvalidMarketConfig();
        }
        marketConfigs[marketId] = MarketConfig({
            enabled: enabled,
            maxLeverageBps: maxLeverageBps,
            maintenanceBps: maintenanceBps
        });
        emit MarketConfigured(marketId, maxLeverageBps, maintenanceBps, enabled);
    }

    function setPolicyRegistry(address policyRegistry_) external onlyOwner {
        policyRegistry = NexoraPolicyRegistry(policyRegistry_);
    }

    function setTreasury(address treasury_) external onlyOwner {
        treasury = treasury_;
    }

    function depositMargin(uint256 amount) external nonReentrant whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        marginBalance[msg.sender] += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit MarginDeposited(msg.sender, amount);
    }

    function withdrawMargin(uint256 amount) external nonReentrant whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        if (marginBalance[msg.sender] < amount) revert InsufficientMargin();
        marginBalance[msg.sender] -= amount;
        usdc.safeTransfer(msg.sender, amount);
        emit MarginWithdrawn(msg.sender, amount);
    }

    function openMarketPosition(
        bytes32 marketId,
        bool isLong,
        uint256 marginUsdc,
        uint256 leverageBps,
        uint256 expectedPrice,
        uint256 maxSlippageBps
    ) external nonReentrant whenNotPaused returns (uint256 receiptId) {
        MarketConfig memory cfg = marketConfigs[marketId];
        if (!cfg.enabled) revert MarketDisabled();
        if (marginUsdc == 0) revert ZeroAmount();
        if (leverageBps < 10_000 || leverageBps > cfg.maxLeverageBps) revert InvalidLeverage();
        if (positions[msg.sender][marketId].isOpen) revert PositionAlreadyOpen();

        if (maxSlippageBps > MAX_ORDER_SLIPPAGE_BPS) revert InvalidSlippage();
        uint256 price = oracle.getPrice(marketId);
        if (!PerpMath.priceWithinSlippage(price, expectedPrice, maxSlippageBps)) revert SlippageExceeded();
        uint256 notionalUsdc = PerpMath.notionalFromMargin(marginUsdc, leverageBps);
        uint256 feeUsdc = PerpMath.fee(notionalUsdc, openCloseFeeBps);
        if (marginBalance[msg.sender] < marginUsdc + feeUsdc) revert InsufficientMargin();

        // Direct wallet users have no registered Nexora agent profile and trade
        // normally. Registered agent wallets consume the shared Nexora policy.
        if (policyRegistry.isAgentActive(msg.sender)) {
            policyRegistry.recordSpendV2(
                msg.sender,
                address(this),
                address(this),
                notionalUsdc,
                marketId,
                1
            );
        }

        vault.reserveExposure(notionalUsdc);
        marginBalance[msg.sender] -= marginUsdc + feeUsdc;
        _routeFee(feeUsdc);

        positions[msg.sender][marketId] = Position({
            isOpen: true,
            isLong: isLong,
            marginUsdc: marginUsdc,
            notionalUsdc: notionalUsdc,
            entryPrice: price,
            openedAt: block.timestamp
        });

        receiptId = receipts.record(
            msg.sender,
            marketId,
            isLong,
            marginUsdc,
            notionalUsdc,
            price,
            isLong ? bytes32("OPEN_LONG") : bytes32("OPEN_SHORT")
        );

        emit PositionOpened(msg.sender, marketId, isLong, marginUsdc, notionalUsdc, price);
    }

    function closePosition(bytes32 marketId) external nonReentrant whenNotPaused returns (int256 pnlUsdc) {
        Position memory pos = positions[msg.sender][marketId];
        if (!pos.isOpen) revert PositionNotOpen();
        uint256 price = oracle.getPrice(marketId);
        pnlUsdc = PerpMath.pnl(pos.isLong, pos.entryPrice, price, pos.notionalUsdc);
        uint256 closingFee = PerpMath.fee(pos.notionalUsdc, openCloseFeeBps);

        delete positions[msg.sender][marketId];
        uint256 feeFromMargin = closingFee > pos.marginUsdc ? pos.marginUsdc : closingFee;
        _routeFee(feeFromMargin);
        uint256 marginAfterFee = pos.marginUsdc - feeFromMargin;

        uint256 returnedMargin;
        if (pnlUsdc > 0) {
            uint256 profit = uint256(pnlUsdc);
            vault.settleExposure(pos.notionalUsdc, profit, address(this));
            returnedMargin = marginAfterFee + profit;
        } else if (pnlUsdc < 0) {
            uint256 loss = uint256(-pnlUsdc);
            uint256 lossPaid = loss > marginAfterFee ? marginAfterFee : loss;
            if (lossPaid > 0) usdc.safeTransfer(address(vault), lossPaid);
            returnedMargin = marginAfterFee - lossPaid;
            vault.releaseExposure(pos.notionalUsdc);
        } else {
            returnedMargin = marginAfterFee;
            vault.releaseExposure(pos.notionalUsdc);
        }

        if (returnedMargin > 0) marginBalance[msg.sender] += returnedMargin;

        receipts.record(
            msg.sender,
            marketId,
            pos.isLong,
            pos.marginUsdc,
            pos.notionalUsdc,
            price,
            pnlUsdc >= 0 ? bytes32("CLOSE_PROFIT") : bytes32("CLOSE_LOSS")
        );

        emit PositionClosed(msg.sender, marketId, pnlUsdc, price, closingFee);
    }

    function liquidate(address trader, bytes32 marketId) external nonReentrant whenNotPaused {
        Position memory pos = positions[trader][marketId];
        if (!pos.isOpen) revert PositionNotOpen();
        MarketConfig memory cfg = marketConfigs[marketId];
        uint256 price = oracle.getPrice(marketId);
        int256 pnlUsdc = PerpMath.pnl(pos.isLong, pos.entryPrice, price, pos.notionalUsdc);
        int256 equity = int256(pos.marginUsdc) + pnlUsdc;
        if (!PerpMath.liquidatable(equity, pos.notionalUsdc, cfg.maintenanceBps)) revert NotLiquidatable();

        delete positions[trader][marketId];

        uint256 remaining;
        if (pnlUsdc > 0) {
            uint256 profit = uint256(pnlUsdc);
            vault.settleExposure(pos.notionalUsdc, profit, address(this));
            remaining = pos.marginUsdc + profit;
        } else {
            vault.releaseExposure(pos.notionalUsdc);
            uint256 loss = pnlUsdc < 0 ? uint256(-pnlUsdc) : 0;
            uint256 marginLoss = loss > pos.marginUsdc ? pos.marginUsdc : loss;
            if (marginLoss > 0) usdc.safeTransfer(address(vault), marginLoss);
            remaining = pos.marginUsdc - marginLoss;
            if (loss > marginLoss && insuranceFund > 0) {
                uint256 insuranceCover = loss - marginLoss;
                if (insuranceCover > insuranceFund) insuranceCover = insuranceFund;
                insuranceFund -= insuranceCover;
                usdc.safeTransfer(address(vault), insuranceCover);
            }
        }

        uint256 penalty = PerpMath.fee(pos.notionalUsdc, liquidationPenaltyBps);
        if (penalty > remaining) penalty = remaining;
        uint256 liquidatorReward = penalty / 2;
        insuranceFund += penalty - liquidatorReward;
        if (liquidatorReward > 0) usdc.safeTransfer(msg.sender, liquidatorReward);
        uint256 traderRemainder = remaining - penalty;
        if (traderRemainder > 0) marginBalance[trader] += traderRemainder;
        emit PositionLiquidated(trader, marketId, msg.sender, equity, penalty);
    }

    function accountEquity(address trader, bytes32 marketId) external view returns (int256) {
        Position memory pos = positions[trader][marketId];
        if (!pos.isOpen) return int256(marginBalance[trader]);
        uint256 price = oracle.getPrice(marketId);
        return int256(marginBalance[trader]) + int256(pos.marginUsdc)
            + PerpMath.pnl(pos.isLong, pos.entryPrice, price, pos.notionalUsdc);
    }

    function _routeFee(uint256 feeUsdc) internal {
        if (feeUsdc == 0) return;
        uint256 vaultFee = (feeUsdc * vaultFeeShareBps) / 10_000;
        uint256 treasuryFee = feeUsdc - vaultFee;
        if (vaultFee > 0) {
            usdc.safeTransfer(address(vault), vaultFee);
            vault.receiveFees(vaultFee);
        }
        if (treasuryFee > 0) usdc.safeTransfer(treasury, treasuryFee);
        emit FeeRouted(feeUsdc, treasuryFee, vaultFee);
    }
}
