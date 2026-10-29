// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {PerpV2OrderSettlement} from "./PerpV2OrderSettlement.sol";

/// @notice Permissionless liquidation entry point; it never holds collateral or chooses execution terms.
/// @dev Eligibility and all balance changes are recomputed atomically by the clearinghouse.
contract PerpV2LiquidationEngine {
    PerpV2OrderSettlement public immutable settlement;

    error InvalidSettlement();

    constructor(address settlement_) {
        if (settlement_.code.length == 0) revert InvalidSettlement();
        settlement = PerpV2OrderSettlement(settlement_);
    }

    function liquidate(
        address liquidatee,
        PerpV2OrderSettlement.Order calldata liquidatorOrder,
        bytes calldata liquidatorSignature,
        uint128 quantity,
        uint128 executionPrice
    ) external {
        settlement.executeLiquidation(liquidatee, liquidatorOrder, liquidatorSignature, quantity, executionPrice);
    }
}
