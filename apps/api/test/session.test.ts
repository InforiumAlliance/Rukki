import { describe, expect, it } from "vitest";
import { SessionManager } from "../src/session.js";

describe("session security (PRD §27.2–27.3)", () => {
  const sm = new SessionManager("x".repeat(48));

  it("round-trips a signed session cookie", () => {
    const s = sm.create({ userId: "u1", discordUserId: "d1", accessToken: "a", refreshToken: "r" });
    const cookie = sm.serializeCookie(s.sessionId);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");

    const restored = sm.verifyCookie(`other=1; ${cookie.split(";")[0]}`);
    expect(restored?.userId).toBe("u1");
  });

  it("rejects tampered signatures", () => {
    const s = sm.create({ userId: "u1", discordUserId: "d1", accessToken: "a", refreshToken: "r" });
    const forged = `rukki_session=${s.sessionId}.deadbeefsignature`;
    expect(sm.verifyCookie(forged)).toBeNull();
  });

  it("revocation invalidates the session", () => {
    const s = sm.create({ userId: "u2", discordUserId: "d2", accessToken: "a", refreshToken: "r" });
    const cookie = sm.serializeCookie(s.sessionId);
    sm.revoke(s.sessionId);
    expect(sm.verifyCookie(cookie.split(";")[0])).toBeNull();
  });
});
