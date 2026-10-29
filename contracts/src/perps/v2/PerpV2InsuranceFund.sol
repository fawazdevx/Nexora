// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../../interfaces/IERC20.sol";
import {PerpTokenTransfers} from "../PerpTokenTransfers.sol";

/// @notice Segregated USDC reserve. There is deliberately no owner withdrawal function.
contract PerpV2InsuranceFund {
    using PerpTokenTransfers for IERC20;

    IERC20 public immutable usdc;
    address public immutable collateral;
    address public owner;
    address public clearinghouse;
    bool public wiringLocked;
    uint256 public totalDeposited;
    uint256 public totalProtocolIncome;
    uint256 public totalCovered;
    uint256 private _entered = 1;

    event ClearinghouseSet(address indexed clearinghouse);
    event WiringLocked();
    event Funded(address indexed funder, uint256 amount);
    event ProtocolIncomeRecorded(uint256 amount, bytes32 indexed reason);
    event ShortfallCovered(bytes32 indexed marketId, address indexed recipient, uint256 amount);

    error Unauthorized();
    error ZeroAddress();
    error ZeroAmount();
    error InvalidToken();
    error InvalidWiring();
    error ReentrantCall();
    error InexactTransfer();
    error InsufficientReserve();

    constructor(address owner_, address usdc_, address collateral_) {
        if (owner_ == address(0) || collateral_ == address(0)) revert ZeroAddress();
        if (usdc_.code.length == 0 || collateral_.code.length == 0) revert InvalidToken();
        owner = owner_;
        usdc = IERC20(usdc_);
        collateral = collateral_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyClearinghouse() {
        if (msg.sender != clearinghouse || clearinghouse == address(0)) revert Unauthorized();
        _;
    }

    modifier nonReentrant() {
        if (_entered != 1) revert ReentrantCall();
        _entered = 2;
        _;
        _entered = 1;
    }

    function setClearinghouse(address engine) external onlyOwner {
        if (wiringLocked || clearinghouse != address(0)) revert InvalidWiring();
        if (engine == address(0) || engine.code.length == 0) revert ZeroAddress();
        clearinghouse = engine;
        emit ClearinghouseSet(engine);
    }

    function lockWiring() external onlyOwner {
        if (clearinghouse == address(0) || wiringLocked) revert InvalidWiring();
        wiringLocked = true;
        emit WiringLocked();
    }

    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 beforeBalance = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        if (usdc.balanceOf(address(this)) - beforeBalance != amount) revert InexactTransfer();
        totalDeposited += amount;
        emit Funded(msg.sender, amount);
    }

    function coverShortfall(bytes32 marketId, uint256 amount) external onlyClearinghouse nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 accountedReserve = totalDeposited + totalProtocolIncome - totalCovered;
        if (amount > accountedReserve || usdc.balanceOf(address(this)) < amount) revert InsufficientReserve();
        usdc.safeTransfer(collateral, amount);
        totalCovered += amount;
        emit ShortfallCovered(marketId, collateral, amount);
    }

    /// @notice Records fees or penalties transferred from the collateral contract by the clearinghouse.
    function recordProtocolIncome(uint256 amount, bytes32 reason) external onlyClearinghouse {
        if (amount == 0) revert ZeroAmount();
        totalProtocolIncome += amount;
        uint256 accounted = totalDeposited + totalProtocolIncome - totalCovered;
        if (usdc.balanceOf(address(this)) < accounted) revert InsufficientReserve();
        emit ProtocolIncomeRecorded(amount, reason);
    }

    function availableReserve() external view returns (uint256) {
        return usdc.balanceOf(address(this));
    }

    function reserveAccounting() external view returns (uint256 actualReserve, uint256 accountedReserve, bool solvent) {
        actualReserve = usdc.balanceOf(address(this));
        accountedReserve = totalDeposited + totalProtocolIncome - totalCovered;
        solvent = actualReserve >= accountedReserve;
    }
}
