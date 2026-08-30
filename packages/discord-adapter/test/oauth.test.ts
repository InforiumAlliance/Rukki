import { describe, expect, it } from "vitest";
import { URL } from "node:url";
import {
  buildAuthorizeUrl,
  buildBotInviteUrl,
  buildBotPermissions,
  evaluateChannelPermissions,
  resolveGuildAuthority,
  RUKKI_COMMANDS,
} from "../src/index.js";

describe("slash command definitions", () => {
  it("every command keeps required options before optional ones (Discord rule)", () => {
    for (const cmd of RUKKI_COMMANDS) {
      const options = ("options" in cmd ? cmd.options : []) as ReadonlyArray<{ required?: boolean }>;
      const firstOptionalIdx = options.findIndex((o) => !o.required);
      if (firstOptionalIdx === -1) continue;
      for (let i = firstOptionalIdx + 1; i < options.length; i++) {
        expect(options[i]!.required ?? false, `${cmd.name} option #${i} must not be required after an optional one`).toBe(false);
      }
    }
  });
});

describe("OAuth URL construction", () => {
  it("includes state and S256 PKCE challenge", () => {
    const url = new URL(
      buildAuthorizeUrl({
        clientId: "abc",
        redirectUri: "https://app.example/cb",
        state: "st123",
        codeChallenge: "chal",
      }),
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("st123");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toContain("guilds");
  });
});

describe("server-side authority validation (PM-002)", () => {
  it("owner flag wins regardless of permission bits", () => {
    expect(resolveGuildAuthority({ owner: true, permissions: "0" })).toBe("owner");
  });

  it("administrator or manage_guild counts as manager", () => {
    expect(resolveGuildAuthority({ owner: false, permissions: String(1n << 3n) })).toBe("manager");
    expect(resolveGuildAuthority({ owner: false, permissions: String(1n << 5n) })).toBe("manager");
  });

  it("plain members are unauthorized - client claims never trusted", () => {
    expect(resolveGuildAuthority({ owner: false, permissions: String(1n << 10n) })).toBe("none");
  });
});

describe("bot install + channel permission evaluation (PM-003/PM-004)", () => {
  it("invite url requests bot + commands scopes with computed permissions", () => {
    const url = new URL(buildBotInviteUrl({ clientId: "42" }));
    expect(url.searchParams.get("scope")).toBe("bot applications.commands");
    const perms = BigInt(url.searchParams.get("permissions")!);
    expect(perms & (1n << 11n)).not.toBe(0n);
    expect(perms & (1n << 17n)).toBe(0n);
  });

  it("mention-everyone only included when explicitly requested (ping safety)", () => {
    const withPing = BigInt(buildBotPermissions(true));
    expect(withPing & (1n << 17n)).not.toBe(0n);
  });

  it("evaluates missing channel permissions into warning/blocked states", () => {
    const ok = evaluateChannelPermissions(String((1n << 10n) | (1n << 11n) | (1n << 16n)));
    expect(ok.status).toBe("ready");
    expect(ok.missing).toEqual([]);

    const partial = evaluateChannelPermissions(String(1n << 10n));
    expect(partial.status).toBe("blocked");
    expect(partial.missing).toContain("SEND_MESSAGES");

    const admin = evaluateChannelPermissions("0", 1n << 3n);
    void admin;
  });
});
