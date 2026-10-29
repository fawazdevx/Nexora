// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NexoraUpgradeable} from "../proxy/NexoraUpgradeable.sol";

contract PerpReceiptRegistry is NexoraUpgradeable {
    struct Receipt {
        address trader;
        bytes32 marketId;
        bool isLong;
        uint256 marginUsdc;
        uint256 notionalUsdc;
        uint256 price;
        bytes32 action;
        uint256 timestamp;
    }

    address public recorder;
    uint256 public nextReceiptId = 1;
    mapping(uint256 => Receipt) public receipts;

    event RecorderSet(address indexed recorder);
    event PerpReceiptRecorded(
        uint256 indexed receiptId,
        address indexed trader,
        bytes32 indexed marketId,
        bytes32 action,
        uint256 notionalUsdc
    );

    error NotRecorder();

    function initialize(address initialOwner) external {
        __Nexora_init(initialOwner);
        nextReceiptId = 1;
    }

    function setRecorder(address recorder_) external onlyOwner {
        recorder = recorder_;
        emit RecorderSet(recorder_);
    }

    function record(
        address trader,
        bytes32 marketId,
        bool isLong,
        uint256 marginUsdc,
        uint256 notionalUsdc,
        uint256 price,
        bytes32 action
    ) external returns (uint256 receiptId) {
        if (msg.sender != recorder) revert NotRecorder();
        receiptId = nextReceiptId++;
        receipts[receiptId] = Receipt({
            trader: trader,
            marketId: marketId,
            isLong: isLong,
            marginUsdc: marginUsdc,
            notionalUsdc: notionalUsdc,
            price: price,
            action: action,
            timestamp: block.timestamp
        });
        emit PerpReceiptRecorded(receiptId, trader, marketId, action, notionalUsdc);
    }
}
