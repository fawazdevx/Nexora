// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IPerpV2FillExecutor, IPerpV2MarketRegistry} from "./IPerpV2.sol";

/// @notice Verifies signed bilateral orders, replay state and fill bounds.
/// @dev This contract never holds user collateral. All financial checks happen atomically in the executor.
contract PerpV2OrderSettlement {
    struct Order {
        address trader;
        bytes32 marketId;
        bool isBuy;
        uint128 quantity;
        uint128 limitPrice;
        uint64 nonce;
        uint64 expiry;
        uint16 maxFeeBps;
        bool reduceOnly;
    }

    bytes32 public constant ORDER_TYPEHASH = keccak256(
        "Order(address trader,bytes32 marketId,bool isBuy,uint128 quantity,uint128 limitPrice,uint64 nonce,uint64 expiry,uint16 maxFeeBps,bool reduceOnly)"
    );
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant NAME_HASH = keccak256("NexoraPerp");
    bytes32 private constant VERSION_HASH = keccak256("2");
    bytes4 private constant EIP1271_MAGIC_VALUE = 0x1626ba7e;
    uint256 private constant SECP256K1N_HALF = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    IPerpV2MarketRegistry public immutable marketRegistry;
    IPerpV2FillExecutor public immutable fillExecutor;
    address public immutable owner;
    address public liquidationEngine;

    mapping(bytes32 orderHash => uint128 filledQuantity) public filled;
    mapping(address trader => mapping(uint64 nonce => bool cancelled)) public cancelledNonce;
    mapping(address trader => uint64 minimumValidNonce) public minValidNonce;
    mapping(address trader => mapping(uint64 nonce => bytes32 orderHash)) public orderForNonce;

    uint256 private _entered = 1;

    event OrderFilled(
        bytes32 indexed orderHash,
        address indexed trader,
        bytes32 indexed marketId,
        uint128 quantity,
        uint128 remainingQuantity
    );
    event MatchedFill(
        bytes32 indexed orderHashA,
        bytes32 indexed orderHashB,
        bytes32 indexed marketId,
        address traderA,
        address traderB,
        bool aIsBuy,
        uint128 quantity,
        uint128 executionPrice,
        uint16 tradeFeeBps
    );
    event NonceCancelled(address indexed trader, uint64 indexed nonce);
    event NoncesInvalidated(address indexed trader, uint64 minimumValidNonce);
    event LiquidationEngineSet(address indexed engine);
    event LiquidationMatched(
        bytes32 indexed orderHash,
        address indexed liquidatee,
        address indexed liquidator,
        bytes32 marketId,
        uint128 quantity,
        uint128 executionPrice
    );

    error ReentrantCall();
    error InvalidAddress();
    error InvalidOrder();
    error InvalidSignature();
    error OrderExpired();
    error OrderTooLongLived();
    error NonceUnavailable();
    error NonceAlreadyUsed();
    error SameTrader();
    error SameSide();
    error InvalidFill();
    error PriceOutsideLimit();
    error FeeLimitExceeded();
    error MarketNotEnabled();
    error SignatureCallFailed();
    error ExecutorOnly();
    error Unauthorized();
    error InvalidLiquidation();
    error LiquidationEngineAlreadySet();

    constructor(address registry_, address executor_, address owner_) {
        if (registry_ == address(0) || executor_ == address(0) || owner_ == address(0)) revert InvalidAddress();
        owner = owner_;
        marketRegistry = IPerpV2MarketRegistry(registry_);
        fillExecutor = IPerpV2FillExecutor(executor_);
    }

    /// @notice One-time wiring keeps liquidation routing immutable after setup.
    function setLiquidationEngine(address engine) external {
        if (msg.sender != owner) revert Unauthorized();
        if (liquidationEngine != address(0)) revert LiquidationEngineAlreadySet();
        if (engine == address(0) || engine.code.length == 0) revert InvalidAddress();
        liquidationEngine = engine;
        emit LiquidationEngineSet(engine);
    }

    modifier nonReentrant() {
        if (_entered != 1) revert ReentrantCall();
        _entered = 2;
        _;
        _entered = 1;
    }

    function hashOrder(Order calldata order) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                ORDER_TYPEHASH,
                order.trader,
                order.marketId,
                order.isBuy,
                order.quantity,
                order.limitPrice,
                order.nonce,
                order.expiry,
                order.maxFeeBps,
                order.reduceOnly
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
    }

    function cancelNonce(uint64 nonce) external {
        cancelledNonce[msg.sender][nonce] = true;
        emit NonceCancelled(msg.sender, nonce);
    }

    function invalidateNoncesBefore(uint64 minimumNonce) external {
        if (minimumNonce <= minValidNonce[msg.sender]) revert NonceUnavailable();
        minValidNonce[msg.sender] = minimumNonce;
        emit NoncesInvalidated(msg.sender, minimumNonce);
    }

    function executeMatch(
        Order calldata orderA,
        bytes calldata signatureA,
        Order calldata orderB,
        bytes calldata signatureB,
        uint128 quantity,
        uint128 executionPrice
    ) external nonReentrant {
        if (orderA.trader == address(0) || orderB.trader == address(0)) revert InvalidAddress();
        if (orderA.trader == orderB.trader) revert SameTrader();
        if (orderA.marketId != orderB.marketId || orderA.isBuy == orderB.isBuy) revert SameSide();
        if (quantity == 0 || executionPrice == 0) revert InvalidFill();

        IPerpV2MarketRegistry.MarketConfig memory market = marketRegistry.getMarket(orderA.marketId);
        if (!market.listed || (!market.enabled && !market.reduceOnly)) revert MarketNotEnabled();

        bytes32 hashA = hashOrder(orderA);
        bytes32 hashB = hashOrder(orderB);
        _validateOrder(orderA, signatureA, hashA, market.maxOrderAgeSeconds);
        _validateOrder(orderB, signatureB, hashB, market.maxOrderAgeSeconds);

        uint128 remainingA = orderA.quantity - filled[hashA];
        uint128 remainingB = orderB.quantity - filled[hashB];
        if (quantity > remainingA || quantity > remainingB) revert InvalidFill();
        if (orderA.isBuy) {
            if (executionPrice > orderA.limitPrice || executionPrice < orderB.limitPrice) revert PriceOutsideLimit();
        } else {
            if (executionPrice < orderA.limitPrice || executionPrice > orderB.limitPrice) revert PriceOutsideLimit();
        }
        if (orderA.maxFeeBps < market.tradeFeeBps || orderB.maxFeeBps < market.tradeFeeBps) {
            revert FeeLimitExceeded();
        }

        // Effects precede the external call; a failed settlement reverts these updates atomically.
        filled[hashA] += quantity;
        filled[hashB] += quantity;
        uint128 leftA = orderA.quantity - filled[hashA];
        uint128 leftB = orderB.quantity - filled[hashB];
        emit OrderFilled(hashA, orderA.trader, orderA.marketId, quantity, leftA);
        emit OrderFilled(hashB, orderB.trader, orderB.marketId, quantity, leftB);

        fillExecutor.settleMatchedFill(
            orderA.trader,
            orderB.trader,
            orderA.marketId,
            orderA.isBuy,
            quantity,
            executionPrice,
            market.tradeFeeBps,
            market.reduceOnly,
            orderA.reduceOnly,
            orderB.reduceOnly
        );

        emit MatchedFill(
            hashA,
            hashB,
            orderA.marketId,
            orderA.trader,
            orderB.trader,
            orderA.isBuy,
            quantity,
            executionPrice,
            market.tradeFeeBps
        );
    }

    /// @notice Validates one signed liquidator order and asks the clearinghouse to close an eligible position.
    /// @dev Called only by the dedicated permissionless liquidation module. The target is not required to sign.
    function executeLiquidation(
        address liquidatee,
        Order calldata liquidatorOrder,
        bytes calldata liquidatorSignature,
        uint128 quantity,
        uint128 executionPrice
    ) external nonReentrant {
        if (msg.sender != liquidationEngine || liquidationEngine == address(0)) {
            revert Unauthorized();
        }
        if (liquidatee == address(0) || liquidatorOrder.trader == address(0) || liquidatee == liquidatorOrder.trader) {
            revert InvalidAddress();
        }
        if (quantity == 0 || executionPrice == 0) revert InvalidFill();

        IPerpV2MarketRegistry.MarketConfig memory market = marketRegistry.getMarket(liquidatorOrder.marketId);
        if (!market.listed) revert MarketNotEnabled();
        bytes32 orderHash = hashOrder(liquidatorOrder);
        _validateOrder(liquidatorOrder, liquidatorSignature, orderHash, market.maxOrderAgeSeconds);
        uint128 remaining = liquidatorOrder.quantity - filled[orderHash];
        if (quantity > remaining) revert InvalidFill();
        if (liquidatorOrder.isBuy) {
            if (executionPrice > liquidatorOrder.limitPrice) revert PriceOutsideLimit();
        } else if (executionPrice < liquidatorOrder.limitPrice) {
            revert PriceOutsideLimit();
        }
        if (liquidatorOrder.maxFeeBps < market.tradeFeeBps) revert FeeLimitExceeded();

        filled[orderHash] += quantity;
        emit OrderFilled(orderHash, liquidatorOrder.trader, liquidatorOrder.marketId, quantity, remaining - quantity);
        fillExecutor.settleLiquidationFill(
            liquidatee,
            liquidatorOrder.trader,
            liquidatorOrder.marketId,
            liquidatorOrder.isBuy,
            quantity,
            executionPrice,
            market.tradeFeeBps,
            market.liquidationPenaltyBps,
            liquidatorOrder.reduceOnly
        );
        emit LiquidationMatched(
            orderHash, liquidatee, liquidatorOrder.trader, liquidatorOrder.marketId, quantity, executionPrice
        );
    }

    function _validateOrder(Order calldata order, bytes calldata signature, bytes32 digest, uint64 maxAge) private {
        if (order.quantity == 0 || order.limitPrice == 0 || order.expiry <= block.timestamp) revert OrderExpired();
        if (order.expiry > block.timestamp + maxAge) revert OrderTooLongLived();
        if (order.nonce < minValidNonce[order.trader] || cancelledNonce[order.trader][order.nonce]) {
            revert NonceUnavailable();
        }
        bytes32 existingHash = orderForNonce[order.trader][order.nonce];
        if (existingHash != bytes32(0) && existingHash != digest) revert NonceAlreadyUsed();
        if (!_isValidSignature(order.trader, digest, signature)) revert InvalidSignature();
        orderForNonce[order.trader][order.nonce] = digest;
    }

    function _isValidSignature(address signer, bytes32 digest, bytes calldata signature) private view returns (bool) {
        if (signer.code.length != 0) {
            (bool success, bytes memory result) =
                signer.staticcall{gas: 50_000}(abi.encodeWithSelector(EIP1271_MAGIC_VALUE, digest, signature));
            if (!success || result.length < 32) return false;
            return abi.decode(result, (bytes4)) == EIP1271_MAGIC_VALUE;
        }

        if (signature.length != 65) return false;
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > SECP256K1N_HALF || (v != 27 && v != 28)) return false;
        return ecrecover(digest, v, r, s) == signer;
    }

    function _domainSeparator() private view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
    }
}
