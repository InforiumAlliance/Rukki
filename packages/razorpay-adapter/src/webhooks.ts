import { createHmac, timingSafeEqual } from "node:crypto";

export class WebhookSignatureError extends Error {
  constructor(message = "Invalid Razorpay webhook signature") {
    super(message);
    this.name = "WebhookSignatureError";
  }
}

export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  webhookSecret: string,
): void {
  if (!signatureHeader) {
    throw new WebhookSignatureError("Missing x-razorpay-signature header");
  }
  const expected = createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new WebhookSignatureError();
  }
}

export interface RazorpayEventKeyInput {
  eventId: string | null;
  eventType: string;
  entityPrimaryId: string | null;
  entityTimestampSec: number | null;
}

export function computeBillingIdempotencyKey(input: RazorpayEventKeyInput): string {
  if (input.eventId) {
    return `rzp:${input.eventType}:${input.eventId}`;
  }
  const h = createHmac("sha256", "idem")
    .update(`${input.eventType}|${input.entityPrimaryId ?? ""}|${input.entityTimestampSec ?? ""}`)
    .digest("hex")
    .slice(0, 32);
  return `rzp:${input.eventType}:${h}`;
}
