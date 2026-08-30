import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface SessionData {
  sessionId: string;
  userId: string;
  discordUserId: string;
  accessToken: string;
  refreshToken: string;
  createdAt: number;
}

export class SessionManager {
  private sessions = new Map<string, SessionData>();

  constructor(private secret: string) {
    if (!secret || secret.length < 32) {
      throw new Error("SESSION_SECRET must be set and at least 32 characters");
    }
  }

  create(data: Omit<SessionData, "sessionId" | "createdAt">): SessionData {
    const session: SessionData = {
      ...data,
      sessionId: randomBytes(24).toString("hex"),
      createdAt: Date.now(),
    };
    this.sessions.set(session.sessionId, session);
    return session;
  }

  get(sessionId: string): SessionData | null {
    return this.sessions.get(sessionId) ?? null;
  }

  revoke(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  sign(value: string): string {
    return createHmac("sha256", this.secret).update(value).digest("base64url");
  }

  serializeCookie(sessionId: string): string {
    const payload = `${sessionId}.${this.sign(sessionId)}`;
    return `rukki_session=${payload}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800`;
  }

  static parseCookieHeader(header: string | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (!header) return out;
    for (const part of header.split(";")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
    return out;
  }

  verifyCookie(header: string | undefined): SessionData | null {
    const cookies = SessionManager.parseCookieHeader(header);
    const raw = cookies["rukki_session"];
    if (!raw) return null;
    const dot = raw.lastIndexOf(".");
    if (dot === -1) return null;
    const sessionId = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    const expected = this.sign(sessionId);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return this.get(sessionId);
  }
}
