import { describe, expect, it } from "vitest";
import { containsPingingMention, sanitizeAdContent, stripInvisibleChars } from "../src/sanitize.js";

describe("ad sanitizer — pings are never delivered (user rule)", () => {
  it("neutralizes @here and @everyone while keeping the rest of the ad intact", () => {
    const ad = "Join us @everyone for game night!\n@here daily events at 8pm.";
    const out = sanitizeAdContent(ad);
    expect(out.removedMassMentions).toBe(2);
    expect(containsPingingMention(out.text)).toBe(false);
    expect(out.text).toContain("game night");
    expect(out.text).not.toBe(ad);
  });

  it("strips user/role/channel mention markup entirely", () => {
    const ad = "Hey <@123456789012345678> check <@&987654321098765432> in <#555444333222111000>";
    const out = sanitizeAdContent(ad);
    expect(out.removedEntityMentions).toBe(3);
    expect(out.text).toBe("Hey  check  in ");
    expect(containsPingingMention(out.text)).toBe(false);
  });

  it("leaves a clean multi-line ad byte-for-byte identical", () => {
    const ad = "🎮 My Community\n\nWe do weekly tournaments.\nLine three stays.\nLine four too.";
    const out = sanitizeAdContent(ad);
    expect(out.text).toBe(ad);
    expect(out.removedMassMentions).toBe(0);
    expect(out.removedEntityMentions).toBe(0);
  });

  it("supports long ads (bigger line allowance) up to the char cap", () => {
    const longAd = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}: community stuff`).join("\n");
    const out = sanitizeAdContent(longAd, 4000);
    expect(out.truncatedTo).toBeNull();
    expect(out.text.split("\n")).toHaveLength(60);
  });

  it("strips invisible formatting characters (LRM, ZWSP, BOM, bidi)", () => {
    const dirty = "\u200EITSUKI\u200E CREW\u200F \u200B\uFEFF";
    expect(stripInvisibleChars(dirty)).toBe("ITSUKI CREW ");
    const out = sanitizeAdContent("Hi \u200Ethere\u200E!");
    expect(out.text).toBe("Hi there!");
  });

  it("keeps ZWJ emoji sequences intact while stripping other invisibles", () => {
    const family = "we are \u{1F468}\u200D\u{1F469}\u200D\u{1F467} friendly";
    const out = sanitizeAdContent(family);
    expect(out.text).toBe(family);
  });
});
