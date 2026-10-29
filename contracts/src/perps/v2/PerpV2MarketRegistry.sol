// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IPerpV2MarketRegistry} from "./IPerpV2.sol";

/// @notice Testnet market parameters with hard-coded protocol ceilings.
/// @dev Fresh, non-proxy deployment. Mainnet governance must add delay and multisig controls.
contract PerpV2MarketRegistry is IPerpV2MarketRegistry {
    address public owner;
    address public riskGuardian;
    mapping(bytes32 => MarketConfig) private _markets;
    bytes32[] private _marketIds;

    uint256 public constant MAX_MARKETS = 8;
    uint32 public constant MAX_LEVERAGE_BPS = 20_000; // 2x
    uint16 public constant MAX_MARGIN_BPS = 10_000;
    uint16 public constant MAX_TRADE_FEE_BPS = 100; // 1% hard ceiling
    uint16 public constant MAX_LIQUIDATION_PENALTY_BPS = 500; // 5% hard ceiling
    uint64 public constant MAX_ORDER_AGE_SECONDS = 1 days;
    uint32 public constant MAX_ORACLE_HEARTBEAT_SECONDS = 1 hours;
    uint16 public constant MAX_ORACLE_DEVIATION_BPS = 2_000; // 20% testnet ceiling
    uint16 public constant MAX_EXECUTION_DEVIATION_BPS = 500; // 5% from last accepted reference
    uint128 public constant MAX_POSITION_NOTIONAL_USDC = 1_000_000e6;
    uint128 public constant MAX_OPEN_INTEREST_USDC = 10_000_000e6;
    uint64 public constant MIN_FUNDING_INTERVAL_SECONDS = 1 minutes;
    uint64 public constant MAX_FUNDING_INTERVAL_SECONDS = 1 days;
    uint64 public constant MAX_FUNDING_RATE_CAP_WAD = 1e16; // 1% per interval hard ceiling

    event OwnerTransferred(address indexed previousOwner, address indexed newOwner);
    event RiskGuardianSet(address indexed previousGuardian, address indexed newGuardian);
    event MarketConfigured(
        bytes32 indexed marketId,
        uint32 maxLeverageBps,
        uint16 initialMarginBps,
        uint16 maintenanceMarginBps,
        uint16 tradeFeeBps,
        uint16 liquidationPenaltyBps,
        uint32 oracleHeartbeatSeconds,
        uint16 oracleDeviationBps,
        uint16 maxExecutionDeviationBps,
        uint128 maxPositionNotionalUsdc,
        uint128 maxOpenInterestUsdc
    );
    event MarketStatusChanged(bytes32 indexed marketId, bool enabled, bool reduceOnly);
    event MarketFundingConfigured(
        bytes32 indexed marketId, uint64 fundingIntervalSeconds, uint64 twapWindowSeconds, uint64 fundingRateCapWad
    );

    error Unauthorized();
    error ZeroAddress();
    error InvalidMarket();
    error InvalidRiskParameters();
    error RiskIncreaseForbidden();
    error TooManyMarkets();

    constructor(address owner_, address riskGuardian_) {
        if (owner_ == address(0) || riskGuardian_ == address(0)) revert ZeroAddress();
        owner = owner_;
        riskGuardian = riskGuardian_;
        emit OwnerTransferred(address(0), owner_);
        emit RiskGuardianSet(address(0), riskGuardian_);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    function transferOwnership(address nextOwner) external onlyOwner {
        if (nextOwner == address(0)) revert ZeroAddress();
        emit OwnerTransferred(owner, nextOwner);
        owner = nextOwner;
    }

    function setRiskGuardian(address nextGuardian) external onlyOwner {
        if (nextGuardian == address(0)) revert ZeroAddress();
        emit RiskGuardianSet(riskGuardian, nextGuardian);
        riskGuardian = nextGuardian;
    }

    function configureMarket(bytes32 marketId, MarketConfig calldata config) external onlyOwner {
        if (marketId == bytes32(0) || !config.listed) revert InvalidMarket();
        if (
            config.maxLeverageBps < 10_000 || config.maxLeverageBps > MAX_LEVERAGE_BPS || config.initialMarginBps == 0
                || config.initialMarginBps > MAX_MARGIN_BPS || config.maintenanceMarginBps == 0
                || config.maintenanceMarginBps >= config.initialMarginBps || config.tradeFeeBps > MAX_TRADE_FEE_BPS
                || config.liquidationPenaltyBps > MAX_LIQUIDATION_PENALTY_BPS || config.maxOrderAgeSeconds == 0
                || config.maxOrderAgeSeconds > MAX_ORDER_AGE_SECONDS || config.oracleHeartbeatSeconds == 0
                || config.oracleHeartbeatSeconds > MAX_ORACLE_HEARTBEAT_SECONDS || config.oracleDeviationBps == 0
                || config.oracleDeviationBps > MAX_ORACLE_DEVIATION_BPS || config.maxExecutionDeviationBps == 0
                || config.maxExecutionDeviationBps > MAX_EXECUTION_DEVIATION_BPS || config.maxPositionNotionalUsdc == 0
                || config.maxPositionNotionalUsdc > MAX_POSITION_NOTIONAL_USDC
                || config.maxOpenInterestUsdc < config.maxPositionNotionalUsdc
                || config.maxOpenInterestUsdc > MAX_OPEN_INTEREST_USDC
        ) revert InvalidRiskParameters();

        // Funding parameters must be within protocol ceilings; TWAP window cannot exceed the interval.
        if (
            config.fundingRateCapWad == 0 || config.fundingRateCapWad > MAX_FUNDING_RATE_CAP_WAD
                || config.fundingIntervalSeconds < MIN_FUNDING_INTERVAL_SECONDS
                || config.fundingIntervalSeconds > MAX_FUNDING_INTERVAL_SECONDS || config.twapWindowSeconds == 0
                || config.twapWindowSeconds > config.fundingIntervalSeconds
        ) revert InvalidRiskParameters();

        // The configured initial margin must support the advertised leverage.
        uint256 minimumInitialMarginBps = (10_000 * 10_000 + config.maxLeverageBps - 1) / config.maxLeverageBps;
        if (config.initialMarginBps < minimumInitialMarginBps) revert InvalidRiskParameters();

        if (!_markets[marketId].listed) {
            if (_marketIds.length >= MAX_MARKETS) revert TooManyMarkets();
            _marketIds.push(marketId);
        }
        _markets[marketId] = config;
        emit MarketConfigured(
            marketId,
            config.maxLeverageBps,
            config.initialMarginBps,
            config.maintenanceMarginBps,
            config.tradeFeeBps,
            config.liquidationPenaltyBps,
            config.oracleHeartbeatSeconds,
            config.oracleDeviationBps,
            config.maxExecutionDeviationBps,
            config.maxPositionNotionalUsdc,
            config.maxOpenInterestUsdc
        );
        emit MarketStatusChanged(marketId, config.enabled, config.reduceOnly);
        emit MarketFundingConfigured(
            marketId, config.fundingIntervalSeconds, config.twapWindowSeconds, config.fundingRateCapWad
        );
    }

    /// @notice The guardian can only stop risk or move the market to reduce-only.
    function setEmergencyStatus(bytes32 marketId, bool enabled, bool reduceOnly) external {
        if (msg.sender != owner && msg.sender != riskGuardian) revert Unauthorized();
        MarketConfig storage config = _markets[marketId];
        if (!config.listed) revert InvalidMarket();
        if (msg.sender == riskGuardian && enabled && !reduceOnly) revert RiskIncreaseForbidden();
        config.enabled = enabled;
        config.reduceOnly = reduceOnly;
        emit MarketStatusChanged(marketId, enabled, reduceOnly);
    }

    function getMarket(bytes32 marketId) external view returns (MarketConfig memory) {
        return _markets[marketId];
    }

    function marketCount() external view returns (uint256) {
        return _marketIds.length;
    }

    function marketAt(uint256 index) external view returns (bytes32) {
        return _marketIds[index];
    }
}
