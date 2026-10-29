// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PerpV2MarketRegistry} from "../src/perps/v2/PerpV2MarketRegistry.sol";
import {PerpV2FundingOracle} from "../src/perps/v2/PerpV2FundingOracle.sol";
import {PerpV2Collateral} from "../src/perps/v2/PerpV2Collateral.sol";
import {PerpV2InsuranceFund} from "../src/perps/v2/PerpV2InsuranceFund.sol";
import {PerpV2Clearinghouse} from "../src/perps/v2/PerpV2Clearinghouse.sol";
import {PerpV2OrderSettlement} from "../src/perps/v2/PerpV2OrderSettlement.sol";
import {PerpV2LiquidationEngine} from "../src/perps/v2/PerpV2LiquidationEngine.sol";
import {IPerpV2MarketRegistry} from "../src/perps/v2/IPerpV2.sol";

interface VmDeployPerpsV2 {
    function envOr(string calldata key, address defaultValue) external view returns (address value);
    function envOr(string calldata key, bool defaultValue) external view returns (bool value);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// @notice Fresh, non-proxy Perps V2 deployment. Does not modify V1 addresses or storage.
/// @dev Testnet bootstrap only; risk and oracle configuration must be independently reviewed before enablement.
contract DeployPerpsV2 {
    VmDeployPerpsV2 private constant vm =
        VmDeployPerpsV2(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 private constant ARC_TESTNET_CHAIN_ID = 5042002;
    address private constant ARC_TESTNET_USDC = 0x3600000000000000000000000000000000000000;
    bytes32 private constant BTC = keccak256("BTC/USD");
    bytes32 private constant ETH = keccak256("ETH/USD");
    bytes32 private constant SOL = keccak256("SOL/USD");

    struct Deployment {
        address marketRegistry;
        address oracle;
        address collateral;
        address insuranceFund;
        address clearinghouse;
        address orderSettlement;
        address liquidationEngine;
        address policyRegistry;
    }

    function run() external returns (Deployment memory deployment) {
        if (block.chainid != ARC_TESTNET_CHAIN_ID) revert UnsupportedChain(block.chainid);

        address owner = vm.envOr("OWNER_ADDRESS", address(0));
        address guardian = vm.envOr("PERP_V2_RISK_GUARDIAN_ADDRESS", address(0));
        address reporter = vm.envOr("PERP_V2_ORACLE_REPORTER_ADDRESS", address(0));
        address treasury = vm.envOr("TREASURY_ADDRESS", address(0));
        address policyRegistryAddress = vm.envOr("POLICY_REGISTRY_ADDRESS", address(0));
        address usdc = vm.envOr("USDC_ADDRESS", ARC_TESTNET_USDC);
        bool enableMarkets = vm.envOr("PERP_V2_ENABLE_MARKETS", false);
        if (
            owner == address(0) || guardian == address(0) || reporter == address(0) || treasury == address(0)
                || policyRegistryAddress == address(0)
        ) revert MissingConfiguration();
        if (usdc.code.length == 0 || policyRegistryAddress.code.length == 0) revert MissingContract();

        vm.startBroadcast();
        PerpV2MarketRegistry registry = new PerpV2MarketRegistry(owner, guardian);
        PerpV2FundingOracle oracle = new PerpV2FundingOracle(owner, reporter, address(registry));
        PerpV2Collateral collateral = new PerpV2Collateral(owner, usdc);
        PerpV2InsuranceFund insurance = new PerpV2InsuranceFund(owner, usdc, address(collateral));
        PerpV2Clearinghouse clearinghouse = new PerpV2Clearinghouse(
            owner,
            guardian,
            treasury,
            address(registry),
            address(oracle),
            address(collateral),
            address(insurance),
            policyRegistryAddress,
            5_000
        );
        PerpV2OrderSettlement settlement =
            new PerpV2OrderSettlement(address(registry), address(clearinghouse), owner);
        PerpV2LiquidationEngine liquidation = new PerpV2LiquidationEngine(address(settlement));

        collateral.setClearinghouse(address(clearinghouse));
        insurance.setClearinghouse(address(clearinghouse));
        clearinghouse.setSettlement(address(settlement));
        settlement.setLiquidationEngine(address(liquidation));
        collateral.lockWiring();
        insurance.lockWiring();
        _configure(registry, BTC, enableMarkets);
        _configure(registry, ETH, enableMarkets);
        _configure(registry, SOL, enableMarkets);
        vm.stopBroadcast();

        deployment = Deployment({
            marketRegistry: address(registry),
            oracle: address(oracle),
            collateral: address(collateral),
            insuranceFund: address(insurance),
            clearinghouse: address(clearinghouse),
            orderSettlement: address(settlement),
            liquidationEngine: address(liquidation),
            policyRegistry: policyRegistryAddress
        });
    }

    function _configure(PerpV2MarketRegistry registry, bytes32 marketId, bool enabled) private {
        registry.configureMarket(
            marketId,
            IPerpV2MarketRegistry.MarketConfig({
                listed: true,
                enabled: enabled,
                reduceOnly: false,
                maxLeverageBps: 20_000,
                initialMarginBps: 5_000,
                maintenanceMarginBps: 2_500,
                tradeFeeBps: 10,
                liquidationPenaltyBps: 100,
                maxOrderAgeSeconds: 1 days,
                oracleHeartbeatSeconds: 90,
                oracleDeviationBps: 2_000,
                maxExecutionDeviationBps: 500,
                maxPositionNotionalUsdc: 250_000e6,
                maxOpenInterestUsdc: 500_000e6,
                fundingIntervalSeconds: 8 hours,
                twapWindowSeconds: 8 hours,
                fundingRateCapWad: 5e14 // 5 bps per 8h interval
            })
        );
    }

    error UnsupportedChain(uint256 chainId);
    error MissingConfiguration();
    error MissingContract();
}
