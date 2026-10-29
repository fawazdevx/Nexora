// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../../interfaces/IERC20.sol";
import {PerpTokenTransfers} from "../PerpTokenTransfers.sol";

/// @notice USDC custody for PerpV2 user collateral; no admin withdrawal path.
contract PerpV2Collateral {
    using PerpTokenTransfers for IERC20;

    IERC20 public immutable usdc;
    address public owner;
    address public clearinghouse;
    bool public wiringLocked;
    uint256 private _entered = 1;

    event ClearinghouseSet(address indexed clearinghouse);
    event WiringLocked();
    event Deposited(address indexed user, uint256 amount);
    event Withdrawn(address indexed user, address indexed recipient, uint256 amount);
    event Paid(address indexed recipient, uint256 amount, bytes32 indexed reason);

    error Unauthorized();
    error ZeroAddress();
    error ZeroAmount();
    error InvalidToken();
    error InvalidWiring();
    error ReentrantCall();
    error InexactTransfer();

    constructor(address owner_, address usdc_) {
        if (owner_ == address(0)) revert ZeroAddress();
        if (usdc_.code.length == 0) revert InvalidToken();
        owner = owner_;
        usdc = IERC20(usdc_);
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

    /// @dev One-time wiring is needed because custody and engine are deployed separately.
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

    function depositFor(address user, uint256 amount) external onlyClearinghouse nonReentrant {
        if (user == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 beforeBalance = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(user, address(this), amount);
        if (usdc.balanceOf(address(this)) - beforeBalance != amount) revert InexactTransfer();
        emit Deposited(user, amount);
    }

    function withdrawTo(address recipient, uint256 amount) external onlyClearinghouse nonReentrant {
        if (recipient == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        usdc.safeTransfer(recipient, amount);
        emit Withdrawn(msg.sender, recipient, amount);
    }

    function pay(address recipient, uint256 amount, bytes32 reason) external onlyClearinghouse nonReentrant {
        if (recipient == address(0)) revert ZeroAddress();
        if (amount == 0) return;
        usdc.safeTransfer(recipient, amount);
        emit Paid(recipient, amount, reason);
    }
}
