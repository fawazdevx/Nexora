// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IPerpV2MarketRegistry, IPerpV2Oracle} from "./IPerpV2.sol";

/// @notice Testnet mark + index price reporter with on-chain time-weighted (TWAP) accumulators.
/// @dev Mark drives PnL, liquidation and execution-deviation checks via getPrice/getPriceUnchecked
///      (identical semantics to the single-price oracle it replaces). Index is the external fair
///      reference. Each series keeps a Uniswap-style cumulative price integral so the clearinghouse
///      can derive an interval TWAP for funding. Not a mainnet oracle: it does not cryptographically
///      authenticate external market data.
contract PerpV2FundingOracle is IPerpV2Oracle {
    struct Series {
        uint128 price; // 1e8 fixed point
        uint64 observedAt; // source observation time (monotonic; heartbeat + deviation checked)
        uint64 snapshotAt; // block.timestamp of the last accepted update (cumulative clock)
        uint256 cumulative; // Σ price_i * dt_i: time-weighted price integral
    }

    IPerpV2MarketRegistry public immutable marketRegistry;
    address public owner;
    address public reporter;
    mapping(bytes32 marketId => Series series) private _mark;
    mapping(bytes32 marketId => Series series) private _index;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ReporterSet(address indexed previousReporter, address indexed newReporter);
    event PricesAccepted(
        bytes32 indexed marketId,
        uint128 markPrice,
        uint128 indexPrice,
        uint64 observedAt,
        uint64 receivedAt,
        bytes32 sourceSetHash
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

    /// @notice Post the mark and index price for a market in one atomic, time-aligned update.
    function setPrices(bytes32 marketId, uint128 markPrice, uint128 indexPrice, uint64 observedAt, bytes32 sourceSetHash)
        external
    {
        if (msg.sender != reporter) revert Unauthorized();
        if (markPrice == 0 || indexPrice == 0) revert InvalidPrice();
        IPerpV2MarketRegistry.MarketConfig memory config = marketRegistry.getMarket(marketId);
        if (!config.listed) revert UnknownMarket();
        if (observedAt > block.timestamp) revert FutureObservation();
        if (block.timestamp - observedAt > config.oracleHeartbeatSeconds) revert StaleObservation();

        _accept(_mark[marketId], markPrice, observedAt, config.oracleDeviationBps);
        _accept(_index[marketId], indexPrice, observedAt, config.oracleDeviationBps);
        emit PricesAccepted(marketId, markPrice, indexPrice, observedAt, uint64(block.timestamp), sourceSetHash);
    }

    function _accept(Series storage series, uint128 price, uint64 observedAt, uint16 oracleDeviationBps) private {
        if (series.observedAt != 0) {
            if (observedAt <= series.observedAt) revert NonMonotonicObservation();
            uint256 diff = price > series.price ? price - series.price : series.price - price;
            if (diff * 10_000 > uint256(series.price) * oracleDeviationBps) revert PriceDeviationExceeded();
            // Accrue the time-weighted integral at the previous price up to now, before overwriting.
            series.cumulative += uint256(series.price) * (block.timestamp - series.snapshotAt);
        }
        series.price = price;
        series.observedAt = observedAt;
        series.snapshotAt = uint64(block.timestamp);
    }

    // --- Mark reads (IPerpV2Oracle: identical semantics to the single-price oracle) ---

    function getPrice(bytes32 marketId) external view override returns (uint128 price, uint64 observedAt) {
        return _checkedRead(_mark[marketId], marketId);
    }

    function getPriceUnchecked(bytes32 marketId) external view override returns (uint128 price, uint64 observedAt) {
        Series memory series = _mark[marketId];
        return (series.price, series.observedAt);
    }

    // --- Index reads ---

    function getIndexPrice(bytes32 marketId) external view override returns (uint128 price, uint64 observedAt) {
        return _checkedRead(_index[marketId], marketId);
    }

    function getIndexPriceUnchecked(bytes32 marketId) external view returns (uint128 price, uint64 observedAt) {
        Series memory series = _index[marketId];
        return (series.price, series.observedAt);
    }

    function _checkedRead(Series memory series, bytes32 marketId) private view returns (uint128, uint64) {
        IPerpV2MarketRegistry.MarketConfig memory config = marketRegistry.getMarket(marketId);
        if (!config.listed || series.price == 0) revert UnknownMarket();
        if (block.timestamp - series.observedAt > config.oracleHeartbeatSeconds) revert PriceStale(marketId);
        return (series.price, series.observedAt);
    }

    // --- Cumulative (TWAP) reads: cumulative extrapolated to the current block. ---

    function markCumulativeNow(bytes32 marketId) external view override returns (uint256 cumulative, uint64 asOf) {
        return _cumulativeNow(_mark[marketId]);
    }

    function indexCumulativeNow(bytes32 marketId) external view override returns (uint256 cumulative, uint64 asOf) {
        return _cumulativeNow(_index[marketId]);
    }

    function _cumulativeNow(Series memory series) private view returns (uint256 cumulative, uint64 asOf) {
        asOf = uint64(block.timestamp);
        if (series.snapshotAt == 0) return (0, asOf);
        cumulative = series.cumulative + uint256(series.price) * (block.timestamp - series.snapshotAt);
    }

    function getMarkSeries(bytes32 marketId) external view returns (Series memory) {
        return _mark[marketId];
    }

    function getIndexSeries(bytes32 marketId) external view returns (Series memory) {
        return _index[marketId];
    }
}
