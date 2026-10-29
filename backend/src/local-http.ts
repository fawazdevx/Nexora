import {createServer, type IncomingMessage, type ServerResponse} from "node:http";
import {pathToFileURL} from "node:url";
import {config} from "./config.js";
import {corsHeaders, handleAppRequest} from "./router.js";
import {assertBodySize} from "./security.js";
import {reconcilePendingMeridianAccounting} from "./x402/meridian-facilitator.js";
import {evaluateAllEarnOptimizers} from "./earn/optimizer.js";

async function handler(req: IncomingMessage, res: ServerResponse) {
  const body = await readJson(req);
  const result = await handleAppRequest({
    method: req.method ?? "GET",
    url: req.url ?? "/",
    host: req.headers.host,
    headers: normalizedHeaders(req.headers),
    body
  });
  const headers = {...corsHeaders(headerValue(req.headers.origin)), ...result.headers};

  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value);
  }

  if (result.body !== undefined && !hasHeader(headers, "content-type")) {
    res.setHeader("content-type", typeof result.body === "string" ? "text/plain; charset=utf-8" : "application/json");
  }
  res.writeHead(result.status);
  res.end(result.body === undefined ? undefined : typeof result.body === "string" ? result.body : JSON.stringify(result.body));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createServer(handler);
  server.listen(config.port, () => {
    console.log(`Nexora API listening on :${config.port}`);
    startBotchainAccountingReconciliation();
    startSaveEarnOptimizer();
  });
}

function startSaveEarnOptimizer() {
  if (!config.earnOptimizer.enabled) return;
  let running = false;
  const evaluate = async () => {
    if (running) return;
    running = true;
    try {
      await evaluateAllEarnOptimizers({execute: config.earnOptimizer.executionEnabled});
    } catch {
      // The secret-protected admin endpoint remains available for diagnostics
      // and serverless schedulers.
    } finally {
      running = false;
    }
  };
  void evaluate();
  const timer = setInterval(() => void evaluate(), config.earnOptimizer.pollIntervalMs);
  timer.unref();
}

function startBotchainAccountingReconciliation() {
  const intervalMs = config.botchain.accountingReconciliationIntervalMs;
  if (intervalMs <= 0) return;
  let running = false;
  const reconcile = async () => {
    if (running) return;
    running = true;
    try {
      await reconcilePendingMeridianAccounting();
    } catch {
      // The authenticated admin endpoint remains available for manual retries.
    } finally {
      running = false;
    }
  };
  void reconcile();
  const timer = setInterval(() => void reconcile(), intervalMs);
  timer.unref();
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return {};

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  assertBodySize(raw);
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function normalizedHeaders(headers: IncomingMessage["headers"]) {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]));
}

function headerValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function hasHeader(headers: Record<string, string>, key: string) {
  return Object.keys(headers).some((name) => name.toLowerCase() === key.toLowerCase());
}
