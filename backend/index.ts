import type {IncomingMessage, ServerResponse} from "node:http";
import {corsHeaders, handleAppRequest} from "./src/router.js";
import {assertBodySize} from "./src/security.js";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const result = await safeHandle(req);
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

async function safeHandle(req: IncomingMessage) {
  try {
    const body = await readJson(req);
    return await handleAppRequest({
      method: req.method ?? "GET",
      url: req.url ?? "/",
      host: req.headers.host,
      headers: normalizedHeaders(req.headers),
      body
    });
  } catch (error) {
    return {
      status: 500,
      body: {
        error: error instanceof Error ? error.message : "backend request failed"
      }
    };
  }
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
