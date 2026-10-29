// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";

library PerpTokenTransfers {
    error TokenCallFailed();

    function safeTransfer(IERC20 token, address to, uint256 amount) internal {
        (bool success, bytes memory result) = address(token).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (!success) revert TokenCallFailed();
        if (result.length != 0 && (result.length < 32 || !abi.decode(result, (bool)))) revert TokenCallFailed();
    }

    function safeTransferFrom(IERC20 token, address from, address to, uint256 amount) internal {
        (bool success, bytes memory result) =
            address(token).call(abi.encodeCall(IERC20.transferFrom, (from, to, amount)));
        if (!success) revert TokenCallFailed();
        if (result.length != 0 && (result.length < 32 || !abi.decode(result, (bool)))) revert TokenCallFailed();
    }
}
