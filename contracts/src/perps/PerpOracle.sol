// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NexoraUpgradeable} from "../proxy/NexoraUpgradeable.sol";

contract PerpOracle is NexoraUpgradeable {
    enum MarketType {
        CRYPTO,
        STOCK
    }

    struct Market {
        string symbol;
        uint256 price;
        uint256 lastUpdated;
        uint256 stalenessThreshold;
        uint256 maxDeviationBps;
        MarketType marketType;
        bool enabled;
    }

    mapping(address => bool) public keepers;
    mapping(bytes32 => Market) public markets;

    event KeeperSet(address indexed keeper, bool allowed);
    event MarketRegistered(bytes32 indexed marketId, string symbol, uint256 stalenessThreshold, MarketType marketType);
    event PriceUpdated(bytes32 indexed marketId, uint256 price, uint256 lastUpdated);

    error NotKeeper();
    error MarketNotEnabled();
    error InvalidPrice();
    error StalePrice(bytes32 marketId);
    error PriceDeviationExceeded(bytes32 marketId, uint256 previousPrice, uint256 nextPrice);

    function initialize(address initialOwner) external {
        __Nexora_init(initialOwner);
        keepers[initialOwner] = true;
        emit KeeperSet(initialOwner, true);
    }

    modifier onlyKeeper() {
        if (!keepers[msg.sender]) revert NotKeeper();
        _;
    }

    function setKeeper(address keeper, bool allowed) external onlyOwner {
        keepers[keeper] = allowed;
        emit KeeperSet(keeper, allowed);
    }

    function registerMarket(bytes32 marketId, string calldata symbol, uint256 stalenessThreshold, MarketType marketType)
        external
        onlyOwner
    {
        Market storage market = markets[marketId];
        market.symbol = symbol;
        market.stalenessThreshold = stalenessThreshold;
        market.maxDeviationBps = 2_000;
        market.marketType = marketType;
        market.enabled = true;
        emit MarketRegistered(marketId, symbol, stalenessThreshold, marketType);
    }

    function setMarketDeviation(bytes32 marketId, uint256 maxDeviationBps) external onlyOwner {
        if (!markets[marketId].enabled) revert MarketNotEnabled();
        markets[marketId].maxDeviationBps = maxDeviationBps;
    }

    function setPrice(bytes32 marketId, uint256 price) external onlyKeeper {
        if (price == 0) revert InvalidPrice();
        Market storage market = markets[marketId];
        if (!market.enabled) revert MarketNotEnabled();

        uint256 previous = market.price;
        if (previous != 0) {
            uint256 diff = price > previous ? price - previous : previous - price;
            if ((diff * 10_000) / previous > market.maxDeviationBps) {
                revert PriceDeviationExceeded(marketId, previous, price);
            }
        }

        market.price = price;
        market.lastUpdated = block.timestamp;
        emit PriceUpdated(marketId, price, block.timestamp);
    }

    function getPrice(bytes32 marketId) external view returns (uint256) {
        Market storage market = markets[marketId];
        if (!market.enabled) revert MarketNotEnabled();
        if (market.price == 0 || block.timestamp > market.lastUpdated + market.stalenessThreshold) {
            revert StalePrice(marketId);
        }
        return market.price;
    }

    function getPriceUnchecked(bytes32 marketId) external view returns (uint256 price, uint256 lastUpdated) {
        Market storage market = markets[marketId];
        return (market.price, market.lastUpdated);
    }
}
