import {Pool} from "pg";
import {
  createPublicClient,
  getAddress,
  hashTypedData,
  http,
  isAddress,
  isHex,
  verifyTypedData,
  type Address,
  type Hex
} from "viem";
import {config} from "../../config.js";

const ARC_TESTNET_CHAIN_ID = 5042002;
const ZERO_HASH = `0x${"0".repeat(64)}` as Hex;
const ORDER_TYPE = [
  {name: "trader", type: "address"},
  {name: "marketId", type: "bytes32"},
  {name: "isBuy", type: "bool"},
  {name: "quantity", type: "uint128"},
  {name: "limitPrice", type: "uint128"},
  {name: "nonce", type: "uint64"},
  {name: "expiry", type: "uint64"},
  {name: "maxFeeBps", type: "uint16"},
  {name: "reduceOnly", type: "bool"}
] as const;
const orderTypes = {Order: ORDER_TYPE};

export type PerpV2Order = {
  trader: Address;
  marketId: Hex;
  isBuy: boolean;
  quantity: bigint;
  limitPrice: bigint;
  nonce: bigint;
  expiry: bigint;
  // viem models EIP-712 uint16 fields as JS numbers (all values fit safely).
  maxFeeBps: number;
  reduceOnly: boolean;
};

type StoredOrder = {order: PerpV2Order; orderHash: Hex; signature: Hex; createdAt: string};
type BookOrder = StoredOrder & {remaining: bigint};

const settlementAbi = [
  {type: "function", name: "hashOrder", stateMutability: "view", inputs: [{name: "order", type: "tuple", components: ORDER_TYPE.map(({name, type}) => ({name, type}))}], outputs: [{type: "bytes32"}]},
  {type: "function", name: "filled", stateMutability: "view", inputs: [{name: "orderHash", type: "bytes32"}], outputs: [{type: "uint128"}]},
  {type: "function", name: "orderForNonce", stateMutability: "view", inputs: [{name: "trader", type: "address"}, {name: "nonce", type: "uint64"}], outputs: [{type: "bytes32"}]},
  {type: "function", name: "cancelledNonce", stateMutability: "view", inputs: [{name: "trader", type: "address"}, {name: "nonce", type: "uint64"}], outputs: [{type: "bool"}]},
  {type: "function", name: "minValidNonce", stateMutability: "view", inputs: [{name: "trader", type: "address"}], outputs: [{type: "uint64"}]}
] as const;

const registryAbi = [{
  type: "function", name: "getMarket", stateMutability: "view", inputs: [{name: "marketId", type: "bytes32"}],
  outputs: [{name: "config", type: "tuple", components: [
    {name: "listed", type: "bool"}, {name: "enabled", type: "bool"}, {name: "reduceOnly", type: "bool"},
    {name: "maxLeverageBps", type: "uint32"}, {name: "initialMarginBps", type: "uint16"},
    {name: "maintenanceMarginBps", type: "uint16"}, {name: "tradeFeeBps", type: "uint16"},
    {name: "liquidationPenaltyBps", type: "uint16"}, {name: "maxOrderAgeSeconds", type: "uint64"},
    {name: "oracleHeartbeatSeconds", type: "uint32"}, {name: "oracleDeviationBps", type: "uint16"},
    {name: "maxExecutionDeviationBps", type: "uint16"}, {name: "maxPositionNotionalUsdc", type: "uint128"},
    {name: "maxOpenInterestUsdc", type: "uint128"}
  ]}]
}] as const;

const eip1271Abi = [{
  type: "function", name: "isValidSignature", stateMutability: "view",
  inputs: [{name: "hash", type: "bytes32"}, {name: "signature", type: "bytes"}],
  outputs: [{type: "bytes4"}]
}] as const;

let pool: Pool | null = null;
let tableReady: Promise<void> | null = null;
const client = createPublicClient({transport: http(config.arc.rpcUrl)});

function database() {
  if (!config.databaseUrl) throw Object.assign(new Error("Perps V2 signed-order relay requires DATABASE_URL"), {status: 503});
  if (!pool) {
    pool = new Pool({
      connectionString: config.databaseUrl,
      ssl: /localhost|127\.0\.0\.1/.test(config.databaseUrl)
        ? undefined
        : {rejectUnauthorized: config.databaseSslRejectUnauthorized}
    });
  }
  return pool;
}

async function ensureOrderTable() {
  if (!tableReady) {
    tableReady = database().query(`
      create table if not exists perps_v2_orders (
        order_hash text primary key,
        market_id text not null,
        trader text not null,
        order_nonce numeric(20, 0) not null,
        is_buy boolean not null,
        quantity numeric(39, 0) not null,
        limit_price numeric(39, 0) not null,
        expiry numeric(20, 0) not null,
        record jsonb not null,
        status text not null default 'open',
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create index if not exists perps_v2_orders_book_idx
        on perps_v2_orders (market_id, status, is_buy, limit_price, created_at);
      create index if not exists perps_v2_orders_trader_idx
        on perps_v2_orders (trader, order_nonce, status);
      create unique index if not exists perps_v2_orders_nonce_idx
        on perps_v2_orders (trader, order_nonce);
    `).then(() => undefined).catch((error) => {
      tableReady = null;
      throw error;
    });
  }
  await tableReady;
}

function configuredAddress(value: string, name: string): Address {
  if (!isAddress(value)) throw Object.assign(new Error(`${name} is not configured`), {status: 503});
  return getAddress(value);
}

function parseUint(value: unknown, name: string, max: bigint): bigint {
  const text = typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
  if (!/^(0|[1-9]\d*)$/.test(text)) throw new Error(`${name} must be an unsigned integer string`);
  const parsed = BigInt(text);
  if (parsed > max) throw new Error(`${name} is out of range`);
  return parsed;
}

function parseOrder(input: unknown): PerpV2Order {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("order must be an object");
  const value = input as Record<string, unknown>;
  if (typeof value.trader !== "string" || !isAddress(value.trader)) throw new Error("order.trader must be a wallet address");
  if (typeof value.marketId !== "string" || !/^0x[\da-fA-F]{64}$/.test(value.marketId)) throw new Error("order.marketId must be bytes32");
  if (typeof value.isBuy !== "boolean" || typeof value.reduceOnly !== "boolean") throw new Error("order side flags must be boolean");
  const trader = getAddress(value.trader);
  const marketId = value.marketId as Hex;
  const quantity = parseUint(value.quantity, "order.quantity", (1n << 128n) - 1n);
  const limitPrice = parseUint(value.limitPrice, "order.limitPrice", (1n << 128n) - 1n);
  const nonce = parseUint(value.nonce, "order.nonce", (1n << 64n) - 1n);
  const expiry = parseUint(value.expiry, "order.expiry", (1n << 64n) - 1n);
  const maxFeeBps = Number(parseUint(value.maxFeeBps, "order.maxFeeBps", (1n << 16n) - 1n));
  if (quantity === 0n || limitPrice === 0n) throw new Error("order quantity and price must be positive");
  return {trader, marketId, isBuy: value.isBuy, quantity, limitPrice, nonce, expiry, maxFeeBps, reduceOnly: value.reduceOnly};
}

function jsonOrder(order: PerpV2Order) {
  return {
    trader: order.trader, marketId: order.marketId, isBuy: order.isBuy,
    quantity: order.quantity.toString(), limitPrice: order.limitPrice.toString(),
    nonce: order.nonce.toString(), expiry: order.expiry.toString(),
    maxFeeBps: order.maxFeeBps.toString(), reduceOnly: order.reduceOnly
  };
}

function fromJson(record: Record<string, unknown>): StoredOrder {
  const order = record.order as Record<string, unknown>;
  return {order: parseOrder(order), orderHash: record.orderHash as Hex, signature: record.signature as Hex, createdAt: String(record.createdAt)};
}

async function verifyOrder(order: PerpV2Order, signature: Hex) {
  const chainId = await client.getChainId();
  if (chainId !== ARC_TESTNET_CHAIN_ID) throw Object.assign(new Error(`Order relay is locked to Arc Testnet (${ARC_TESTNET_CHAIN_ID})`), {status: 503});
  const settlement = configuredAddress(config.perpsV2.orderSettlement, "PERP_V2_ORDER_SETTLEMENT_ADDRESS");
  const registry = configuredAddress(config.perpsV2.marketRegistry, "PERP_V2_MARKET_REGISTRY_ADDRESS");
  const domain = {name: "NexoraPerp", version: "2", chainId, verifyingContract: settlement};
  const digest = hashTypedData({domain, types: orderTypes, primaryType: "Order", message: order});
  const onchainHash = await client.readContract({address: settlement, abi: settlementAbi, functionName: "hashOrder", args: [order]});
  if (digest.toLowerCase() !== onchainHash.toLowerCase()) throw new Error("EIP-712 order hash does not match the settlement contract");

  const orderCode = await client.getCode({address: order.trader});
  let validSignature = false;
  if (!orderCode || orderCode === "0x") {
    validSignature = await verifyTypedData({address: order.trader, domain, types: orderTypes, primaryType: "Order", message: order, signature});
  } else {
    try {
      const magic = await client.readContract({address: order.trader, abi: eip1271Abi, functionName: "isValidSignature", args: [digest, signature]});
      validSignature = magic.toLowerCase() === "0x1626ba7e";
    } catch {
      validSignature = false;
    }
  }
  if (!validSignature) throw new Error("Order signature is invalid for the stated trader");

  const block = await client.getBlock({blockTag: "latest"});
  const market = await client.readContract({address: registry, abi: registryAbi, functionName: "getMarket", args: [order.marketId]});
  if (!market.listed || (!market.enabled && !market.reduceOnly)) throw new Error("Perps market is not accepting orders");
  if (order.expiry <= block.timestamp || order.expiry > block.timestamp + market.maxOrderAgeSeconds) throw new Error("Order expiry is outside the market's allowed window");
  const existingHash = await client.readContract({address: settlement, abi: settlementAbi, functionName: "orderForNonce", args: [order.trader, order.nonce]});
  if (existingHash !== ZERO_HASH && existingHash.toLowerCase() !== digest.toLowerCase()) throw new Error("This nonce is already bound to another signed order");
  const minNonce = await client.readContract({address: settlement, abi: settlementAbi, functionName: "minValidNonce", args: [order.trader]});
  const cancelled = await client.readContract({address: settlement, abi: settlementAbi, functionName: "cancelledNonce", args: [order.trader, order.nonce]});
  if (order.nonce < minNonce || cancelled) throw new Error("Order nonce has been cancelled or invalidated");

  const notional = (order.quantity * order.limitPrice + 999_999_999_999n) / 1_000_000_000_000n;
  if (notional > market.maxPositionNotionalUsdc) throw new Error("Order exceeds the configured per-position notional cap");
  if (order.maxFeeBps < Number(market.tradeFeeBps)) throw new Error("Signed fee ceiling is below the current market fee");
  return {settlement, digest, blockTimestamp: block.timestamp};
}

export async function submitPerpV2Order(input: {order?: unknown; signature?: unknown}) {
  const order = parseOrder(input.order);
  if (typeof input.signature !== "string" || !isHex(input.signature) || input.signature.length < 4 || input.signature.length > 2050) {
    throw new Error("signature must be a valid EIP-712 signature");
  }
  const signature = input.signature as Hex;
  const {digest} = await verifyOrder(order, signature);
  await ensureOrderTable();
  const storedAt = new Date().toISOString();
  const record = {order: jsonOrder(order), orderHash: digest, signature, createdAt: storedAt};
  const db = await database().connect();
  try {
    await db.query("begin");
    // Serialize posts per trader so the open-order cap cannot be raced by parallel requests.
    await db.query("select pg_advisory_xact_lock(hashtext($1))", [order.trader.toLowerCase()]);
    const existing = await db.query("select record, status from perps_v2_orders where order_hash = $1", [digest.toLowerCase()]);
    if (existing.rowCount) {
      await db.query("commit");
      return {
        accepted: true,
        duplicate: true,
        orderHash: digest,
        order: (existing.rows[0].record as Record<string, unknown>).order,
        status: existing.rows[0].status
      };
    }
    const active = await db.query(
      "select count(*)::int as count from perps_v2_orders where trader = $1 and status = 'open' and expiry > $2",
      [order.trader.toLowerCase(), Math.floor(Date.now() / 1000).toString()]
    );
    if (Number(active.rows[0]?.count ?? 0) >= 50) {
      throw Object.assign(new Error("This wallet has reached the 50 active signed-order testnet limit"), {status: 429});
    }
    const result = await db.query(
      `insert into perps_v2_orders (order_hash, market_id, trader, order_nonce, is_buy, quantity, limit_price, expiry, record)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       on conflict (order_hash) do nothing returning record`,
      [digest.toLowerCase(), order.marketId.toLowerCase(), order.trader.toLowerCase(), order.nonce.toString(), order.isBuy,
        order.quantity.toString(), order.limitPrice.toString(), order.expiry.toString(), JSON.stringify(record)]
    );
    if (!result.rowCount) throw Object.assign(new Error("This order was already submitted"), {status: 409});
    await db.query("commit");
    return {accepted: true, duplicate: false, orderHash: digest, order: record.order, createdAt: storedAt};
  } catch (error) {
    await db.query("rollback").catch(() => undefined);
    if (typeof error === "object" && error && "code" in error && (error as {code?: unknown}).code === "23505") {
      throw Object.assign(new Error("Another signed order already uses this wallet nonce"), {status: 409});
    }
    throw error;
  } finally {
    db.release();
  }
}

export async function readPerpV2OrderBook(marketId: string) {
  if (!/^0x[\da-fA-F]{64}$/.test(marketId)) throw new Error("marketId must be bytes32");
  await ensureOrderTable();
  const block = await client.getBlock({blockTag: "latest"});
  const db = database();
  // Limit each side only after sorting by price-time priority. Capping the combined
  // set by age first can hide a newer, better-priced order behind 200 stale levels.
  const [bidRows, askRows] = await Promise.all([
    db.query(
      `select record from perps_v2_orders
       where market_id = $1 and status = 'open' and expiry > $2 and is_buy = true
       order by limit_price desc, created_at asc limit 200`,
      [marketId.toLowerCase(), block.timestamp.toString()]
    ),
    db.query(
      `select record from perps_v2_orders
       where market_id = $1 and status = 'open' and expiry > $2 and is_buy = false
       order by limit_price asc, created_at asc limit 200`,
      [marketId.toLowerCase(), block.timestamp.toString()]
    )
  ]);
  const rows = [...bidRows.rows, ...askRows.rows];
  const settlement = configuredAddress(config.perpsV2.orderSettlement, "PERP_V2_ORDER_SETTLEMENT_ADDRESS");
  const candidates: BookOrder[] = [];
  for (let offset = 0; offset < rows.length; offset += 10) {
    const group = rows.slice(offset, offset + 10);
    await Promise.all(group.map(async (row) => {
      const stored = fromJson(row.record as Record<string, unknown>);
      const [filled, cancelled, minNonce] = await Promise.all([
        client.readContract({address: settlement, abi: settlementAbi, functionName: "filled", args: [stored.orderHash]}),
        client.readContract({address: settlement, abi: settlementAbi, functionName: "cancelledNonce", args: [stored.order.trader, stored.order.nonce]}),
        client.readContract({address: settlement, abi: settlementAbi, functionName: "minValidNonce", args: [stored.order.trader]})
      ]);
      const remaining = stored.order.quantity > filled ? stored.order.quantity - filled : 0n;
      if (cancelled || stored.order.nonce < minNonce || remaining === 0n) return;
      candidates.push({...stored, remaining});
    }));
  }

  const bids = candidates.filter((entry) => entry.order.isBuy).sort((a, b) => {
    if (a.order.limitPrice !== b.order.limitPrice) return a.order.limitPrice > b.order.limitPrice ? -1 : 1;
    return a.createdAt.localeCompare(b.createdAt);
  });
  const asks = candidates.filter((entry) => !entry.order.isBuy).sort((a, b) => {
    if (a.order.limitPrice !== b.order.limitPrice) return a.order.limitPrice < b.order.limitPrice ? -1 : 1;
    return a.createdAt.localeCompare(b.createdAt);
  });
  let match: null | Record<string, unknown> = null;
  for (const bid of bids) {
    for (const ask of asks) {
      if (bid.order.trader.toLowerCase() === ask.order.trader.toLowerCase()) continue;
      if (bid.order.limitPrice < ask.order.limitPrice) break;
      const maker = bid.createdAt <= ask.createdAt ? bid : ask;
      const quantity = bid.remaining < ask.remaining ? bid.remaining : ask.remaining;
      match = {
        orderA: jsonOrder(bid.order), signatureA: bid.signature,
        orderB: jsonOrder(ask.order), signatureB: ask.signature,
        quantity: quantity.toString(), executionPrice: maker.order.limitPrice.toString(),
        settlementIsPermissionless: true, confirmation: "Proposal only; Arc contract validation and settlement are still required."
      };
      break;
    }
    if (match) break;
  }

  const toBookEntry = (entry: BookOrder) => ({
    order: jsonOrder(entry.order), orderHash: entry.orderHash, signature: entry.signature,
    remaining: entry.remaining.toString(), createdAt: entry.createdAt
  });
  return {marketId, blockNumber: block.number.toString(), bids: bids.slice(0, 20).map(toBookEntry), asks: asks.slice(0, 20).map(toBookEntry), match};
}

export async function markPerpV2NonceCancelled(input: {trader?: unknown; nonce?: unknown}) {
  if (typeof input.trader !== "string" || !isAddress(input.trader)) throw new Error("trader must be a wallet address");
  const trader = getAddress(input.trader);
  const nonce = parseUint(input.nonce, "nonce", (1n << 64n) - 1n);
  const settlement = configuredAddress(config.perpsV2.orderSettlement, "PERP_V2_ORDER_SETTLEMENT_ADDRESS");
  const [cancelled, minimum] = await Promise.all([
    client.readContract({address: settlement, abi: settlementAbi, functionName: "cancelledNonce", args: [trader, nonce]}),
    client.readContract({address: settlement, abi: settlementAbi, functionName: "minValidNonce", args: [trader]})
  ]);
  if (!cancelled && nonce >= minimum) throw new Error("Onchain order cancellation has not been confirmed");
  await ensureOrderTable();
  const result = await database().query(
    "update perps_v2_orders set status = 'cancelled', updated_at = now() where trader = $1 and order_nonce = $2 and status = 'open' returning order_hash",
    [trader.toLowerCase(), nonce.toString()]
  );
  return {cancelled: true, trader, nonce: nonce.toString(), affectedOrders: result.rowCount};
}
