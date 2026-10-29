// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";
import {NexoraUpgradeable} from "../proxy/NexoraUpgradeable.sol";
import {PerpTokenTransfers} from "./PerpTokenTransfers.sol";

contract PerpVault is NexoraUpgradeable {
    using PerpTokenTransfers for IERC20;

    IERC20 public usdc;
    address public clearinghouse;
    uint256 public totalShares;
    uint256 public feeAssets;
    mapping(address => uint256) public balanceOf;
    // Appended after the original proxy storage fields for upgrade safety.
    uint256 public reservedExposure;

    event ClearinghouseSet(address indexed clearinghouse);
    event Deposited(address indexed user, uint256 assets, uint256 shares);
    event Withdrawn(address indexed user, uint256 assets, uint256 shares);
    event FeesReceived(uint256 amount);
    event PnlPaid(address indexed receiver, uint256 amount);
    event ExposureReserved(uint256 amount, uint256 totalReserved);
    event ExposureReleased(uint256 amount, uint256 totalReserved);

    error NotClearinghouse();
    error ZeroAmount();
    error InsufficientShares();
    error TransferFailed();
    error InsufficientAvailableAssets();
    error InsolventVault();
    error InvalidExposure();
    // Deprecated: retained in the error ABI for clients built against the
    // earlier implementation. Payouts are now limited by unreserved assets.
    error PayoutExceedsExposure();

    function initialize(address initialOwner, address usdc_) external {
        __Nexora_init(initialOwner);
        usdc = IERC20(usdc_);
    }

    function setClearinghouse(address clearinghouse_) external onlyOwner {
        clearinghouse = clearinghouse_;
        emit ClearinghouseSet(clearinghouse_);
    }

    function totalAssets() public view returns (uint256) {
        return usdc.balanceOf(address(this));
    }

    function availableAssets() public view returns (uint256) {
        uint256 assets = totalAssets();
        return assets > reservedExposure ? assets - reservedExposure : 0;
    }

    function previewDeposit(uint256 assets) public view returns (uint256) {
        uint256 supply = totalShares;
        uint256 assetsBefore = totalAssets();
        if (supply == 0) return assets;
        if (assetsBefore == 0) revert InsolventVault();
        return (assets * supply) / assetsBefore;
    }

    function previewRedeem(uint256 shares) public view returns (uint256) {
        if (totalShares == 0) return 0;
        return (totalAssets() * shares) / totalShares;
    }

    function deposit(uint256 assets) external nonReentrant whenNotPaused returns (uint256 shares) {
        if (assets == 0) revert ZeroAmount();
        shares = previewDeposit(assets);
        if (shares == 0) revert ZeroAmount();
        totalShares += shares;
        balanceOf[msg.sender] += shares;
        usdc.safeTransferFrom(msg.sender, address(this), assets);
        emit Deposited(msg.sender, assets, shares);
    }

    function redeem(uint256 shares) external nonReentrant whenNotPaused returns (uint256 assets) {
        if (shares == 0) revert ZeroAmount();
        if (balanceOf[msg.sender] < shares) revert InsufficientShares();
        assets = previewRedeem(shares);
        if (assets > availableAssets()) revert InsufficientAvailableAssets();
        balanceOf[msg.sender] -= shares;
        totalShares -= shares;
        usdc.safeTransfer(msg.sender, assets);
        emit Withdrawn(msg.sender, assets, shares);
    }

    function reserveExposure(uint256 amount) external onlyClearinghouse {
        if (amount == 0 || amount > availableAssets()) revert InsufficientAvailableAssets();
        reservedExposure += amount;
        emit ExposureReserved(amount, reservedExposure);
    }

    function releaseExposure(uint256 amount) external onlyClearinghouse {
        if (amount == 0 || amount > reservedExposure) revert InvalidExposure();
        reservedExposure -= amount;
        emit ExposureReleased(amount, reservedExposure);
    }

    function settleExposure(uint256 exposure, uint256 payout, address receiver) external onlyClearinghouse {
        if (exposure == 0 || exposure > reservedExposure) revert InvalidExposure();
        uint256 remainingExposure = reservedExposure - exposure;
        uint256 assets = totalAssets();
        // A winning position may owe more than its own notional reservation.
        // Pay only from liquidity left after honoring every other reservation.
        if (assets < remainingExposure || payout > assets - remainingExposure) revert InsufficientAvailableAssets();
        reservedExposure = remainingExposure;
        if (payout > 0) usdc.safeTransfer(receiver, payout);
        emit ExposureReleased(exposure, reservedExposure);
        emit PnlPaid(receiver, payout);
    }

    function receiveFees(uint256 amount) external {
        if (msg.sender != clearinghouse) revert NotClearinghouse();
        feeAssets += amount;
        emit FeesReceived(amount);
    }

    modifier onlyClearinghouse() {
        if (msg.sender != clearinghouse) revert NotClearinghouse();
        _;
    }
}
