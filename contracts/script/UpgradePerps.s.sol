// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PerpClearinghouse} from "../src/perps/PerpClearinghouse.sol";
import {PerpVault} from "../src/perps/PerpVault.sol";
import {NexoraPolicyRegistry} from "../src/NexoraPolicyRegistry.sol";

interface VmPerpsUpgrade {
    function startBroadcast() external;
    function stopBroadcast() external;
    function envAddress(string calldata key) external view returns (address value);
}

/// @notice Upgrades the Perps proxy addresses already deployed on Arc Testnet.
/// @dev Run with the same owner account that owns the Perps proxies and policy registry.
contract UpgradePerps {
    VmPerpsUpgrade internal constant vm =
        VmPerpsUpgrade(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal constant ARC_TESTNET_CHAIN_ID = 5042002;

    function run() external returns (address clearinghouseImplementation, address vaultImplementation) {
        if (block.chainid != ARC_TESTNET_CHAIN_ID) revert UnsupportedChain(block.chainid);
        address clearinghouseProxy = vm.envAddress("PERP_CLEARINGHOUSE_PROXY_ADDRESS");
        address vaultProxy = vm.envAddress("PERP_VAULT_PROXY_ADDRESS");
        address policyRegistryAddress = vm.envAddress("POLICY_REGISTRY_ADDRESS");

        vm.startBroadcast();
        NexoraPolicyRegistry(policyRegistryAddress).setFacilitator(clearinghouseProxy, true);
        clearinghouseImplementation = address(new PerpClearinghouse());
        vaultImplementation = address(new PerpVault());
        PerpClearinghouse(clearinghouseProxy).upgradeTo(clearinghouseImplementation);
        PerpVault(vaultProxy).upgradeTo(vaultImplementation);
        PerpClearinghouse(clearinghouseProxy).setPolicyRegistry(policyRegistryAddress);
        vm.stopBroadcast();
    }

    error UnsupportedChain(uint256 chainId);
}
