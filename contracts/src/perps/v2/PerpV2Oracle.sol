// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IPerpV2MarketRegistry} from "./IPerpV2.sol";

/// @notice Testnet-only price reporter with explicit source timestamp and bounded updates.
/// @dev It does not cryptographically authenticate external market data. Do not use as a mainnet oracle.
contract PerpV2Oracle {
    struct PriceReport {
        uint128 price;
        uint64 observedAt;
        uint64 receivedAt;
        bytes32 sourceSetHash;
    }

    IPerpV2MarketRegistry public immutable marketRegistry;
    address public owner;
    address public reporter;
    mapping(bytes32 marketId => PriceReport report) private _reports;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ReporterSet(address indexed previousReporter, address indexed newReporter);
    event PriceAccepted(
        bytes32 indexed marketId, uint128 price, uint64 observedAt, uint64 receivedAt, bytes32 sourceSetHash
    );

    error Unauthorized();
    error ZeroAddress();
    error InvalidPrice();
    error UnknownMarket();
    error FutureObservation();
    error StaleObservation();
    error NonMonotonicObservation();
    error PriceDeviationExceeded();
    error PriceStale(bytes32 marketId);

    constructor(address owner_, address reporter_, address registry_) {
        if (owner_ == address(0) || reporter_ == address(0) || registry_ == address(0)) revert ZeroAddress();
        owner = owner_;
        reporter = reporter_;
        marketRegistry = IPerpV2MarketRegistry(registry_);
        emit OwnershipTransferred(address(0), owner_);
        emit ReporterSet(address(0), reporter_);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    function transferOwnership(address nextOwner) external onlyOwner {
        if (nextOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, nextOwner);
        owner = nextOwner;
    }

    function setReporter(address nextReporter) external onlyOwner {
        if (nextReporter == address(0)) revert ZeroAddress();
        emit ReporterSet(reporter, nextReporter);
        reporter = nextReporter;
    }

    function setPrice(bytes32 marketId, uint128 price, uint64 observedAt, bytes32 sourceSetHash) external {
        if (msg.sender != reporter) revert Unauthorized();
        if (price == 0) revert InvalidPrice();
        IPerpV2MarketRegistry.MarketConfig memory config = marketRegistry.getMarket(marketId);
        if (!config.listed) revert UnknownMarket();
        if (observedAt > block.timestamp) revert FutureObservation();
        if (block.timestamp - observedAt > config.oracleHeartbeatSeconds) revert StaleObservation();

        PriceReport storage previous = _reports[marketId];
        if (previous.observedAt != 0) {
            if (observedAt <= previous.observedAt) revert NonMonotonicObservation();
            uint256 diff = price > previous.price ? price - previous.price : previous.price - price;
            if (diff * 10_000 > uint256(previous.price) * config.oracleDeviationBps) {
                revert PriceDeviationExceeded();
            }
        }

        _reports[marketId] = PriceReport({
            price: price, observedAt: observedAt, receivedAt: uint64(block.timestamp), sourceSetHash: sourceSetHash
        });
        emit PriceAccepted(marketId, price, observedAt, uint64(block.timestamp), sourceSetHash);
    }

    function getPrice(bytes32 marketId) external view returns (uint128 price, uint64 observedAt) {
        IPerpV2MarketRegistry.MarketConfig memory config = marketRegistry.getMarket(marketId);
        PriceReport memory report = _reports[marketId];
        if (!config.listed || report.price == 0) revert UnknownMarket();
        if (block.timestamp - report.observedAt > config.oracleHeartbeatSeconds) revert PriceStale(marketId);
        return (report.price, report.observedAt);
    }

    function getPriceUnchecked(bytes32 marketId) external view returns (uint128 price, uint64 observedAt) {
        PriceReport memory report = _reports[marketId];
        return (report.price, report.observedAt);
    }

    function getReport(bytes32 marketId) external view returns (PriceReport memory) {
        return _reports[marketId];
    }
}
