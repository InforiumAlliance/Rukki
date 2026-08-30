import { describe, expect, it } from "vitest";
import { effectivePingMode, PLANS } from "../src/plans.js";

describe("ping entitlements — Free users can never ping (user rule)", () => {
  it("free plan only allows none", () => {
    expect(PLANS.free.allowedPingModes).toEqual(["none"]);
    expect(effectivePingMode("free", "none")).toBe("none");
  });

  it("free requests for role/here/everyone silently downgrade to none", () => {
    expect(effectivePingMode("free", "here")).toBe("none");
    expect(effectivePingMode("free", "everyone")).toBe("none");
    expect(effectivePingMode("free", "role")).toBe("none");
  });

  it("paid plans may choose any ping mode", () => {
    for (const plan of ["basic", "pro", "max"] as const) {
      expect(PLANS[plan].allowedPingModes).toContain("role");
      expect(effectivePingMode(plan, "here")).toBe("here");
    }
  });
});
