// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PerpClearinghouse} from "../src/perps/PerpClearinghouse.sol";
import {PerpOracle} from "../src/perps/PerpOracle.sol";
import {PerpReceiptRegistry} from "../src/perps/PerpReceiptRegistry.sol";
import {PerpVault} from "../src/perps/PerpVault.sol";
import {NexoraPolicyRegistry} from "../src/NexoraPolicyRegistry.sol";
import {NexoraProxy} from "../src/proxy/NexoraProxy.sol";

contract MockUsdc {
    string public constant name = "Mock USDC";
    string public constant symbol = "USDC";
    uint8 public constant decimals = 6;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "BALANCE");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "BALANCE");
        require(allowance[from][msg.sender] >= amount, "ALLOWANCE");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

interface Vm {
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function expectRevert(bytes4 selector) external;
}

contract PerpsTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    bytes32 internal constant BTC = keccak256("BTC/USD");
    address internal constant OWNER = address(0xA11CE);
    address internal constant TREASURY = address(0xFEE);
    address internal constant TRADER = address(0xB0B);
    address internal constant AGENT = address(0xA6E17);
    address internal constant LIQUIDATOR = address(0x1111);

    MockUsdc internal usdc;
    PerpOracle internal oracle;
    NexoraPolicyRegistry internal policy;
    PerpReceiptRegistry internal receipts;
    PerpVault internal vault;
    PerpClearinghouse internal clearinghouse;

    function _deploy() internal {
        usdc = new MockUsdc();
        PerpOracle oracleImpl = new PerpOracle();
        NexoraPolicyRegistry policyImpl = new NexoraPolicyRegistry();
        PerpReceiptRegistry receiptsImpl = new PerpReceiptRegistry();
        PerpVault vaultImpl = new PerpVault();
        PerpClearinghouse clearinghouseImpl = new PerpClearinghouse();

        oracle = PerpOracle(address(new NexoraProxy(
            address(oracleImpl),
            abi.encodeCall(PerpOracle.initialize, (OWNER))
        )));
        policy = NexoraPolicyRegistry(address(new NexoraProxy(
            address(policyImpl),
            abi.encodeWithSignature("initialize(address)", OWNER)
        )));
        receipts = PerpReceiptRegistry(address(new NexoraProxy(
            address(receiptsImpl),
            abi.encodeCall(PerpReceiptRegistry.initialize, (OWNER))
        )));
        vault = PerpVault(address(new NexoraProxy(
            address(vaultImpl),
            abi.encodeCall(PerpVault.initialize, (OWNER, address(usdc)))
        )));
        clearinghouse = PerpClearinghouse(address(new NexoraProxy(
            address(clearinghouseImpl),
            abi.encodeCall(
                PerpClearinghouse.initialize,
                (OWNER, address(usdc), address(oracle), address(policy), address(vault), address(receipts), TREASURY)
            )
        )));

        vm.startPrank(OWNER);
        oracle.registerMarket(BTC, "BTC/USD", 1 hours, PerpOracle.MarketType.CRYPTO);
        oracle.setPrice(BTC, 100_000e8);
        clearinghouse.configureMarket(BTC, 10_000 * 10, 500, true);
        vault.setClearinghouse(address(clearinghouse));
        receipts.setRecorder(address(clearinghouse));
        policy.setFacilitator(address(clearinghouse), true);
        vm.stopPrank();
    }

    function testHotWalletCanDepositOpenCloseAndWithdraw() external {
        _deploy();
        usdc.mint(TRADER, 101e6);
        usdc.mint(address(0xAA1), 100e6);

        vm.startPrank(address(0xAA1));
        usdc.approve(address(vault), 100e6);
        vault.deposit(100e6);
        vm.stopPrank();

        vm.startPrank(TRADER);
        usdc.approve(address(clearinghouse), 101e6);
        clearinghouse.depositMargin(101e6);
        clearinghouse.openMarketPosition(BTC, true, 20e6, 50_000, 100_000e8, 50);
        vm.stopPrank();

        require(clearinghouse.marginBalance(TRADER) == 80_950_000, "OPEN_BALANCE");
        require(usdc.balanceOf(TREASURY) == 30_000, "OPEN_TREASURY_FEE");
        require(vault.feeAssets() == 20_000, "OPEN_VAULT_FEE");
        require(vault.reservedExposure() == 100e6, "EXPOSURE_RESERVED");
        require(vault.availableAssets() == 20_000, "WITHDRAWAL_CAPACITY_RESERVED");

        vm.expectRevert(PerpVault.InsufficientAvailableAssets.selector);
        vm.prank(address(0xAA1));
        vault.redeem(100e6);

        vm.prank(OWNER);
        oracle.setPrice(BTC, 110_000e8);

        vm.prank(TRADER);
        int256 pnl = clearinghouse.closePosition(BTC);

        require(pnl == 10e6, "PNL");
        require(clearinghouse.marginBalance(TRADER) == 110_900_000, "CLOSE_BALANCE");
        require(usdc.balanceOf(TREASURY) == 60_000, "TOTAL_TREASURY_FEE");
        require(vault.feeAssets() == 40_000, "TOTAL_VAULT_FEE");
        require(usdc.balanceOf(address(vault)) == 90_040_000, "VAULT_AFTER_PNL");
        require(vault.reservedExposure() == 0, "EXPOSURE_RELEASED");

        vm.prank(TRADER);
        clearinghouse.withdrawMargin(110_900_000);
        require(usdc.balanceOf(TRADER) == 110_900_000, "WITHDRAWN");
    }

    function testProfitAbovePositionNotionalUsesOnlyUnreservedVaultLiquidity() external {
        _deploy();
        usdc.mint(TRADER, 11e6);
        usdc.mint(address(0xAA1), 1_000e6);

        vm.startPrank(address(0xAA1));
        usdc.approve(address(vault), 1_000e6);
        vault.deposit(1_000e6);
        vm.stopPrank();

        vm.startPrank(TRADER);
        usdc.approve(address(clearinghouse), 11e6);
        clearinghouse.depositMargin(11e6);
        clearinghouse.openMarketPosition(BTC, true, 10e6, 50_000, 100_000e8, 50);
        vm.stopPrank();

        // Every oracle update stays within the configured 20% per-update move.
        vm.startPrank(OWNER);
        oracle.setPrice(BTC, 120_000e8);
        oracle.setPrice(BTC, 144_000e8);
        oracle.setPrice(BTC, 172_800e8);
        oracle.setPrice(BTC, 207_360e8);
        vm.stopPrank();

        vm.prank(TRADER);
        int256 pnl = clearinghouse.closePosition(BTC);

        require(pnl == 53_680_000, "PROFIT_ABOVE_NOTIONAL");
        (bool isOpen,,,,,) = clearinghouse.positions(TRADER, BTC);
        require(!isOpen, "POSITION_REMAINS_OPEN");
        require(vault.reservedExposure() == 0, "EXPOSURE_NOT_RELEASED");
        require(usdc.balanceOf(address(vault)) >= 946_330_000, "VAULT_PAYOUT_NOT_SETTLED");
    }

    function testProfitSettlementCannotConsumeOtherPositionsReservedAssets() external {
        _deploy();
        usdc.mint(TRADER, 11e6);
        usdc.mint(address(0xAA1), 50e6);

        vm.startPrank(address(0xAA1));
        usdc.approve(address(vault), 50e6);
        vault.deposit(50e6);
        vm.stopPrank();

        vm.startPrank(TRADER);
        usdc.approve(address(clearinghouse), 11e6);
        clearinghouse.depositMargin(11e6);
        clearinghouse.openMarketPosition(BTC, true, 10e6, 50_000, 100_000e8, 50);
        vm.stopPrank();

        vm.startPrank(OWNER);
        oracle.setPrice(BTC, 120_000e8);
        oracle.setPrice(BTC, 144_000e8);
        oracle.setPrice(BTC, 172_800e8);
        oracle.setPrice(BTC, 207_360e8);
        vm.stopPrank();

        vm.prank(TRADER);
        vm.expectRevert(PerpVault.InsufficientAvailableAssets.selector);
        clearinghouse.closePosition(BTC);

        (bool isOpen,,,,,) = clearinghouse.positions(TRADER, BTC);
        require(isOpen, "REVERT_MUST_PRESERVE_POSITION_STATE");
    }

    function testAgentPolicyBlocksExcessLeverage() external {
        _deploy();
        usdc.mint(AGENT, 100e6);

        vm.startPrank(OWNER);
        policy.registerAgent(AGENT, OWNER, bytes32(0));
        policy.setPolicy(AGENT, 200e6, 30e6, false, false, true);
        policy.setPolicyV2(AGENT, 0, 0, 0, 0, uint64(block.timestamp + 7 days), true, false);
        policy.setAllowedService(AGENT, BTC, true);
        vm.stopPrank();

        vm.startPrank(AGENT);
        usdc.approve(address(clearinghouse), 100e6);
        clearinghouse.depositMargin(100e6);
        vm.expectRevert(NexoraPolicyRegistry.TransactionCapExceeded.selector);
        clearinghouse.openMarketPosition(BTC, true, 10e6, 50_000, 100_000e8, 50);
        vm.stopPrank();
    }

    function testOpenRejectsPriceOutsideUserSlippage() external {
        _deploy();
        usdc.mint(TRADER, 20e6);

        vm.startPrank(TRADER);
        usdc.approve(address(clearinghouse), 20e6);
        clearinghouse.depositMargin(20e6);
        vm.stopPrank();

        vm.prank(OWNER);
        oracle.setPrice(BTC, 102_000e8);

        vm.prank(TRADER);
        vm.expectRevert(PerpClearinghouse.SlippageExceeded.selector);
        clearinghouse.openMarketPosition(BTC, true, 10e6, 20_000, 100_000e8, 100);
    }

    function testLiquidationClosesUnsafePosition() external {
        _deploy();
        usdc.mint(TRADER, 11e6);
        usdc.mint(address(0xAA1), 100e6);

        vm.startPrank(address(0xAA1));
        usdc.approve(address(vault), 100e6);
        vault.deposit(100e6);
        vm.stopPrank();

        vm.startPrank(TRADER);
        usdc.approve(address(clearinghouse), 11e6);
        clearinghouse.depositMargin(11e6);
        clearinghouse.openMarketPosition(BTC, true, 10e6, 50_000, 100_000e8, 50);
        vm.stopPrank();

        vm.prank(OWNER);
        oracle.setPrice(BTC, 80_000e8);

        vm.prank(LIQUIDATOR);
        clearinghouse.liquidate(TRADER, BTC);

        (bool isOpen,,,,,) = clearinghouse.positions(TRADER, BTC);
        require(!isOpen, "NOT_CLOSED");
    }
}
