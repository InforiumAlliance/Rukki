import { describe, expect, it } from "vitest";
import {
  chunkAdContent,
  preserveDiscordSpacing,
  renderAdLayout,
  reflowAdDescription,
} from "../src/messages.js";

describe("chunkAdContent", () => {
  it("keeps short ads in one message", () => {
    expect(chunkAdContent("hello")).toEqual(["hello"]);
  });

  it("splits long ads at line boundaries under 2000 chars", () => {
    const long = Array.from({ length: 100 }, (_, i) => `line ${i} with some text content here`).join("\n");
    const chunks = chunkAdContent(long);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1900);
    expect(chunks.join("\n")).toContain("line 99");
  });

  it("hard-splits when there is no newline", () => {
    const long = "x".repeat(5000);
    const chunks = chunkAdContent(long);
    expect(chunks.length).toBe(3);
    expect(chunks.join("")).toBe(long);
  });
});

describe("renderAdLayout", () => {
  it("renders name header, description and footer in fixed sequence — no box", () => {
    const ad = renderAdLayout({
      serverName: "Gaming Hub",
      description: "We host weekly tournaments.\nJoin our community!",
      inviteUrl: "https://discord.gg/abc123",
      cta: "Say hi in #general",
      category: "gaming",
      tags: ["fps", "ranked"],
    });

    expect(ad).not.toContain("╔");
    expect(ad).not.toContain("║");
    expect(ad).toMatch(/^\*\*Gaming Hub\*\*\n\nWe host weekly tournaments\./);
    expect(ad.indexOf("We host weekly tournaments.")).toBeLessThan(ad.indexOf("Category: gaming"));
    expect(ad.indexOf("Category: gaming")).toBeLessThan(ad.indexOf("Tags: fps, ranked"));
    expect(ad.indexOf("Tags: fps, ranked")).toBeLessThan(ad.indexOf("Join: https://discord.gg/abc123"));
    expect(ad.indexOf("Join: https://discord.gg/abc123")).toBeLessThan(ad.indexOf("> Say hi in #general"));
  });

  it("keeps the header a single clean line for every name length", () => {
    for (const name of ["A", "Medium Name", "A very long server name that goes on and on and on"]) {
      const ad = renderAdLayout({ serverName: name, description: "d", inviteUrl: "https://discord.gg/x" });
      const header = ad.split("\n")[0]!;
      expect(header).toBe(`**${name}**`);
    }
  });

  it("omits empty optional sections but always keeps the join link", () => {
    const ad = renderAdLayout({ serverName: "Solo", description: "desc", inviteUrl: "https://discord.gg/solo" });
    expect(ad).not.toContain("Category:");
    expect(ad).not.toContain("Tags:");
    expect(ad).toContain("Join: https://discord.gg/solo");
  });

  it("falls back to a default label when the name is blank", () => {
    const ad = renderAdLayout({ serverName: "   ", description: "desc", inviteUrl: "https://discord.gg/x" });
    expect(ad).toContain("**Partner Server**");
  });

  it("ignores invisible padding characters in the name header", () => {
    const dirty = "\u200EITSUKI CREW\u200E\u200F\u200B\uFEFF";
    const ad = renderAdLayout({ serverName: dirty, description: "d", inviteUrl: "https://discord.gg/x" });
    expect(ad).toContain("**ITSUKI CREW**");
    expect(ad).not.toContain("…");
    expect(ad).not.toContain("\u200E");
  });
});

describe("reflowAdDescription", () => {
  it("rebuilds line structure in a collapsed one-line ad", () => {
    const blob =
      "**ITSUKI CREW" + " ".repeat(20) + "------------------------------------------" + " ".repeat(8) +
      "⋆ Welcome to itsuki crew ⋆ Server info :- - Active staff / mod - Friendly members - Events / Giveaway" +
      " ------------------------------------------ ⋆ Ping:- @everyone @here ⋆ Intro:- itsuki_preview.gif";
    const out = reflowAdDescription(blob);

    expect(out).not.toContain("**");
    expect(out).toContain("ITSUKI CREW\n\n------------------------------------------");
    expect(out).toContain("\n⋆ Welcome to itsuki crew");
    expect(out).toContain("\n⋆ Server info :-\n- Active staff / mod\n- Friendly members\n- Events / Giveaway");
    expect(out).toContain("\n⋆ Ping:- @everyone @here");
    expect(out.split("\n")).toContain("------------------------------------------");
  });

  it("leaves already multi-line ads untouched", () => {
    const good = "Line one is here.\nLine two follows.\n- item a\n- item b";
    expect(reflowAdDescription(good)).toBe(good);
  });

  it("keeps balanced bold but drops stray unbalanced markers", () => {
    expect(reflowAdDescription("**Bold title** and **Pair**")).toContain("**Bold title**");
    expect(reflowAdDescription("Broken ** mark")).not.toContain("**");
  });

  it("keeps up to two blank lines the author left between sections", () => {
    const spaced = "Section A\n\n\n\nSection B";
    expect(reflowAdDescription(spaced)).toBe("Section A\n\n\nSection B");
    const single = "Top\n\nBottom";
    expect(reflowAdDescription(single)).toBe(single);
  });

  it("decodes slash-command fossils: 2 spaces = newline, 3 spaces = blank line", () => {
    const blob =
      "⋆ Welcome to itsuki crew  ⋆ Server info :-  - Active staff / mod - Friendly members" +
      "   ⋆ What we need :-  - More partnerships";
    const out = reflowAdDescription(blob);
    expect(out).toContain(
      "⋆ Welcome to itsuki crew\n⋆ Server info :-\n- Active staff / mod\n- Friendly members",
    );
    expect(out).toContain("- Friendly members\n\n⋆ What we need :-\n- More partnerships");
  });
});

describe("preserveDiscordSpacing", () => {
  it("turns multi-space runs into non-breaking spaces Discord won't collapse", () => {
    const out = preserveDiscordSpacing("Intro:-   aligned text");
    expect(out).toBe("Intro:-\u00A0\u00A0\u00A0aligned text");
  });

  it("preserves leading indentation of every line", () => {
    const out = preserveDiscordSpacing("top\n      indented deep\nnormal");
    expect(out.split("\n")[1]).toBe("\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0indented deep");
  });

  it("expands tabs to a fixed width", () => {
    expect(preserveDiscordSpacing("a\tb")).toContain("a");
    expect(preserveDiscordSpacing("a\tb").split("a")[1]!.length).toBe(5);
  });
});

describe("renderAdLayout spacing fidelity", () => {
  it("delivers the author's decorative layout exactly as typed", () => {
    const ad = renderAdLayout({
      serverName: "ITSUKI CREW",
      description: "⋆ Server info :-\n      Active staff / mod\n⋆ What we need:-\n        More partnerships",
      inviteUrl: "https://discord.gg/itsuki",
    });
    expect(ad).toContain("⋆ Server info :-\n\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0Active staff / mod");
    expect(ad).toContain("\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0More partnerships");
  });
});
