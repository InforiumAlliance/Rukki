import { describe, expect, it, beforeEach } from "vitest";
import { createHmac } from "node:crypto";
import { buildApp } from "../apps/api/src/server.ts";
import type { InMemoryStores } from "@rukki/core";

const SECRET = "w".repeat(40);

function sign(body: string): string {
  return createHmac("sha256", SECRET).update(body).digest("hex");
}

describe("M8 — Razorpay billing", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let stores: InMemoryStores;

  beforeEach(async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = SECRET;
    process.env.RAZORPAY_KEY_ID = "rzp_test_key";
    app = await buildApp({ logger: false, sessionSecret: "s".repeat(48) });
    stores = (app as unknown as { rukki: { stores: InMemoryStores } }).rukki.stores;
  });

  const subBody = (event: string, status: string, planId: string, currentEnd?: number) =>
    JSON.stringify({
      event,
      payload: {
        subscription: {
          entity: {
            id: "sub_NfxTPpUz7mZmqP",
            plan_id: `plan_${planId}_monthly`,
            status,
            current_start: 1756000000,
            current_end: currentEnd ?? 1758600000,
          },
        },
      },
    });

  it("accepts a validly-signed activation webhook and grants Pro entitlement", async () => {
    const body = subBody("subscription.activated", "active", "pro");
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/razorpay",
      payload: body,
      headers: { "x-razorpay-signature": sign(body), "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, applied: true, state: "active" });

    const ent = await new (await import("@rukki/core")).EntitlementService(stores.billing)
      .effectiveEntitlement("g_NfxTPpUz7mZmqP");
    expect(ent.planId).toBe("pro");
    expect(ent.allowance).toBe(30);
    expect(ent.aiEnabled).toBe(true);
  });

  it("rejects forged signatures (SEC-004 / release blocker)", async () => {
    const body = subBody("subscription.activated", "active", "max");
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/razorpay",
      payload: body,
      headers: { "x-razorpay-signature": "deadbeef".repeat(6), "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("duplicate webhook replay applies entitlement only once", async () => {
    const body = subBody("subscription.activated", "active", "basic");
    const headers = { "x-razorpay-signature": sign(body), "content-type": "application/json" };
    const first = await app.inject({ method: "POST", url: "/webhooks/razorpay", payload: body, headers });
    const second = await app.inject({ method: "POST", url: "/webhooks/razorpay", payload: body, headers });

    expect(first.json().applied).toBe(true);
    expect(second.json().applied).toBe(false);

    const snaps = await stores.billing.entitlements.listForGuild("g_NfxTPpUz7mZmqP");
    expect(snaps.filter((s) => s.planId === "basic")).toHaveLength(1);
  });

  it("halted subscription enters past_due with 3-day grace; paid access continues in grace", async () => {
    const activate = subBody("subscription.activated", "active", "pro");
    await app.inject({
      method: "POST",
      url: "/webhooks/razorpay",
      payload: activate,
      headers: { "x-razorpay-signature": sign(activate), "content-type": "application/json" },
    });

    const halt = subBody("subscription.halted", "halted", "pro");
    await app.inject({
      method: "POST",
      url: "/webhooks/razorpay",
      payload: halt,
      headers: { "x-razorpay-signature": sign(halt), "content-type": "application/json" },
    });

    const svc = new (await import("@rukki/core")).EntitlementService(stores.billing);
    const duringGrace = await svc.effectiveEntitlement("g_NfxTPpUz7mZmqP");
    expect(duringGrace.planId).toBe("pro");

    const afterGrace = await svc.effectiveEntitlement(
      "g_NfxTPpUz7mZmqP",
      new Date(Date.now() + 4 * 24 * 3600_000),
    );
    expect(afterGrace.planId).toBe("free");
  });

  it("expired subscription downgrades to free with zero AI", async () => {
    const activate = subBody("subscription.activated", "active", "max");
    await app.inject({
      method: "POST",
      url: "/webhooks/razorpay",
      payload: activate,
      headers: { "x-razorpay-signature": sign(activate), "content-type": "application/json" },
    });
    const expired = subBody("subscription.completed", "completed", "max");
    await app.inject({
      method: "POST",
      url: "/webhooks/razorpay",
      payload: expired,
      headers: { "x-razorpay-signature": sign(expired), "content-type": "application/json" },
    });

    const svc = new (await import("@rukki/core")).EntitlementService(stores.billing);
    const ent = await svc.effectiveEntitlement("g_NfxTPpUz7mZmqP");
    expect(ent.planId).toBe("free");
    expect(ent.aiEnabled).toBe(false);
    expect(ent.allowance).toBe(5);
  });

  it("billing audit trail is written for every processed event", async () => {
    const body = subBody("subscription.charged", "active", "pro");
    await app.inject({
      method: "POST",
      url: "/webhooks/razorpay",
      payload: body,
      headers: { "x-razorpay-signature": sign(body), "content-type": "application/json" },
    });
    const audits = [...(stores as unknown as { auditCol: Map<string, unknown> }).auditCol.values()];
    expect(audits.length).toBeGreaterThan(0);
  });
});
