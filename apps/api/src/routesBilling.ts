import type { FastifyInstance } from "fastify";
import { verifyRazorpayWebhookSignature, computeBillingIdempotencyKey } from "@rukki/razorpay-adapter";
import { EntitlementService, type BillingRepositories } from "@rukki/core";
import { PLANS, type PlanId } from "@rukki/shared";

export interface BillingRouteDeps {
  webhookSecret: string | null;
  keyId: string | null;
  billing: BillingRepositories;
}

interface RazorpayBody {
  event: string;
  payload?: {
    subscription?: {
      entity?: {
        id: string;
        plan_id?: string;
        status?: string;
        current_start?: number;
        current_end?: number;
      };
    };
  };
}

function planFromRazorpayPlanId(planId: string | undefined): PlanId | null {
  if (!planId) return null;
  const lower = planId.toLowerCase();
  if (lower.includes("basic")) return "basic";
  if (lower.includes("pro")) return "pro";
  if (lower.includes("max")) return "max";
  return null;
}

export function registerBillingRoutes(app: FastifyInstance, deps: BillingRouteDeps): void {
  const entitlements = new EntitlementService(deps.billing);

  app.post("/webhooks/razorpay", async (request, reply) => {
    if (!deps.webhookSecret) return reply.code(503).send({ error: "billing_not_configured" });

    const raw = (request as unknown as { rawBody?: string }).rawBody;
    const signature = request.headers["x-razorpay-signature"];
    if (!raw || typeof signature !== "string") {
      return reply.code(400).send({ error: "missing_body_or_signature" });
    }

    try {
      verifyRazorpayWebhookSignature(raw, signature, deps.webhookSecret);
    } catch {
      return reply.code(401).send({ error: "invalid_signature" });
    }

    let body: RazorpayBody;
    try {
      body = JSON.parse(raw) as RazorpayBody;
    } catch {
      return reply.code(400).send({ error: "bad_json" });
    }

    const subEntity = body.payload?.subscription?.entity ?? null;
    const guildId = subEntity?.id
      ? `g_${subEntity.id.split("_").pop()}`
      : `g_unknown_${Date.now()}`;
    const eventKey = computeBillingIdempotencyKey({
      eventId: (body as unknown as { event_id?: string }).event_id ?? null,
      eventType: body.event,
      entityPrimaryId: subEntity?.id ?? null,
      entityTimestampSec: subEntity?.current_end ?? null,
    });

    const result = await entitlements.applyWebhookEvent({
      providerEventKey: eventKey,
      eventType: body.event,
      payload: body,
      guildId,
      planId: planFromRazorpayPlanId(subEntity?.plan_id),
      sub: subEntity,
    });

    return reply.code(200).send({ ok: true, applied: result.applied, state: result.state });
  });

  app.post("/api/guilds/:guildId/billing/checkout", async (request, reply) => {
    if (!deps.keyId) return reply.code(503).send({ error: "billing_not_configured" });
    const { guildId } = request.params as { guildId: string };
    const body = request.body as { plan?: PlanId; interval?: "monthly" | "annual" };

    const requested = body.plan ?? "pro";
    if (!(requested in PLANS) || requested === "free") {
      return reply.code(400).send({ error: "invalid_plan" });
    }
    void guildId;

    return {
      checkoutUrl: `${process.env.APP_BASE_URL ?? ""}/dashboard/billing/checkout?plan=${requested}&interval=${body.interval ?? "monthly"}`,
      note: "Hosted Razorpay Checkout - card data never touches Rukki servers",
    };
  });
}
