import {encodeX402Header, NexoraX402Client, parseXPaymentHeader} from "./client.js";
import {createPaymentRequirements, paymentRequiredResponseForVersion} from "./requirements.js";
import {dispatchReceiptCallback} from "./webhook.js";
import type {NexoraX402Config, X402Context} from "./types.js";

export type NexoraNextHandler = (request: Request, context: X402Context) => Response | Promise<Response>;

export function withNexoraX402(config: NexoraX402Config, handler: NexoraNextHandler) {
  const client = new NexoraX402Client(config.facilitatorUrl);

  return async function nexoraX402Route(request: Request) {
    const paymentRequirements = createPaymentRequirements({
      ...config,
      resource: config.resource ?? request.url
    });
    const payment = parseXPaymentHeader(request.headers.get("payment-signature") ?? request.headers.get("x-payment"));
    const envelope = request.headers.get("x-nexora-envelope") || null;

    if (!payment) {
      return paymentRequired(paymentRequirements);
    }
    if (config.requireEnvelope && !envelope) {
      return paymentRequired(paymentRequirements, "envelope_required");
    }

    const verification = await client.verify(payment, paymentRequirements, envelope);
    if (!verification.isValid) {
      return paymentRequired(paymentRequirements, verification.invalidReason);
    }

    const settlement = config.settle === false ? undefined : await client.settle(payment, paymentRequirements, envelope);
    if (settlement && !settlement.success) {
      return paymentRequired(paymentRequirements, settlement.errorReason);
    }

    await dispatchReceiptCallback(config.onReceipt, {paymentRequirements, verification, settlement});
    const response = await handler(request, {payment, paymentRequirements, verification, settlement});
    if (settlement) {
      const receiptHeader = encodeX402Header(settlement);
      response.headers.set("PAYMENT-RESPONSE", receiptHeader);
      response.headers.set("X-PAYMENT-RESPONSE", receiptHeader);
    }
    return response;
  };
}

function paymentRequired(paymentRequirements: ReturnType<typeof createPaymentRequirements>, reason?: string) {
  const version = Number(paymentRequirements.extra?.x402Version) === 1 ? 1 : 2;
  const body = {
    ...paymentRequiredResponseForVersion(paymentRequirements, version),
    ...(reason ? {error: reason} : {})
  };
  return Response.json(
    body,
    {
      status: 402,
      headers: {
        "x-accept-payment": "x402",
        "x402-version": String(version),
        "PAYMENT-REQUIRED": encodeX402Header(body)
      }
    }
  );
}
