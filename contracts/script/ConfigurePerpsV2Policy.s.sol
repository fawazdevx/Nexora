// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NexoraPolicyRegistry} from "../src/NexoraPolicyRegistry.sol";

interface VmConfigurePerpsV2Policy {
    function envAddress(string calldata key) external view returns (address value);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// @notice Explicit second step: let the shared Nexora Policy Registry record Perps V2 risk-increasing spend.
/// @dev Run only with the Policy Registry owner's signer after reviewing the deployment manifest.
contract ConfigurePerpsV2Policy {
    VmConfigurePerpsV2Policy private constant vm =
        VmConfigurePerpsV2Policy(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external {
        address policyRegistry = vm.envAddress("POLICY_REGISTRY_ADDRESS");
        address clearinghouse = vm.envAddress("PERP_V2_CLEARINGHOUSE_ADDRESS");
        if (policyRegistry.code.length == 0 || clearinghouse.code.length == 0) revert MissingContract();

        vm.startBroadcast();
        NexoraPolicyRegistry(policyRegistry).setFacilitator(clearinghouse, true);
        vm.stopBroadcast();
    }

    error MissingContract();
}
