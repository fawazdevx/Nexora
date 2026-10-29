// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PerpClearinghouse} from "../src/perps/PerpClearinghouse.sol";
import {PerpOracle} from "../src/perps/PerpOracle.sol";
import {PerpReceiptRegistry} from "../src/perps/PerpReceiptRegistry.sol";
import {PerpVault} from "../src/perps/PerpVault.sol";
import {NexoraPolicyRegistry} from "../src/NexoraPolicyRegistry.sol";
import {NexoraProxy} from "../src/proxy/NexoraProxy.sol";

interface Vm {
    function startBroadcast() external;
    function stopBroadcast() external;
    function envOr(string calldata key, address defaultValue) external view returns (address value);
}

contract DeployPerps {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 internal constant ARC_TESTNET_CHAIN_ID = 5042002;
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    address internal constant ZERO_ADDRESS = address(0);
    bytes32 internal constant BTC = keccak256("BTC/USD");
    bytes32 internal constant ETH = keccak256("ETH/USD");
    bytes32 internal constant SOL = keccak256("SOL/USD");

    struct Deployment {
        address oracle;
        address policyRegistry;
        address receipts;
        address vault;
        address clearinghouse;
    }

    function run() external returns (Deployment memory deployment) {
        if (block.chainid != ARC_TESTNET_CHAIN_ID) revert UnsupportedChain(block.chainid);
        address owner = vm.envOr("OWNER_ADDRESS", tx.origin);
        address usdc = vm.envOr("USDC_ADDRESS", ARC_USDC);
        address treasury = vm.envOr("TREASURY_ADDRESS", owner);
        address policyRegistryAddress = vm.envOr("POLICY_REGISTRY_ADDRESS", ZERO_ADDRESS);
        address oracleKeeper = vm.envOr("PERP_ORACLE_KEEPER_ADDRESS", owner);
        if (policyRegistryAddress == ZERO_ADDRESS) revert MissingPolicyRegistry();

        vm.startBroadcast();

        PerpOracle oracleImpl = new PerpOracle();
        PerpReceiptRegistry receiptsImpl = new PerpReceiptRegistry();
        PerpVault vaultImpl = new PerpVault();
        PerpClearinghouse clearinghouseImpl = new PerpClearinghouse();

        PerpOracle oracle = PerpOracle(address(new NexoraProxy(
            address(oracleImpl),
            abi.encodeCall(PerpOracle.initialize, (owner))
        )));
        PerpReceiptRegistry receipts = PerpReceiptRegistry(address(new NexoraProxy(
            address(receiptsImpl),
            abi.encodeCall(PerpReceiptRegistry.initialize, (owner))
        )));
        PerpVault vault = PerpVault(address(new NexoraProxy(
            address(vaultImpl),
            abi.encodeCall(PerpVault.initialize, (owner, usdc))
        )));
        PerpClearinghouse clearinghouse = PerpClearinghouse(address(new NexoraProxy(
            address(clearinghouseImpl),
            abi.encodeCall(
                PerpClearinghouse.initialize,
                (owner, usdc, address(oracle), policyRegistryAddress, address(vault), address(receipts), treasury)
            )
        )));
        oracle.registerMarket(BTC, "BTC/USD", 90, PerpOracle.MarketType.CRYPTO);
        oracle.registerMarket(ETH, "ETH/USD", 90, PerpOracle.MarketType.CRYPTO);
        oracle.registerMarket(SOL, "SOL/USD", 90, PerpOracle.MarketType.CRYPTO);
        if (oracleKeeper != owner) oracle.setKeeper(oracleKeeper, true);

        clearinghouse.configureMarket(BTC, 100_000, 500, true);
        clearinghouse.configureMarket(ETH, 50_000, 500, true);
        clearinghouse.configureMarket(SOL, 20_000, 750, true);

        vault.setClearinghouse(address(clearinghouse));
        receipts.setRecorder(address(clearinghouse));
        NexoraPolicyRegistry(policyRegistryAddress).setFacilitator(address(clearinghouse), true);

        vm.stopBroadcast();

        deployment = Deployment({
            oracle: address(oracle),
            policyRegistry: policyRegistryAddress,
            receipts: address(receipts),
            vault: address(vault),
            clearinghouse: address(clearinghouse)
        });
    }

    error MissingPolicyRegistry();
    error UnsupportedChain(uint256 chainId);
}
