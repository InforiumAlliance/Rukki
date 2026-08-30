import { describe, expect, it, beforeEach } from "vitest";
import { buildAdPopup, createCommandHandlers, shouldOpenAdPopup } from "../src/commandHandlers.js";
import { DomainEventCollector, InMemoryStores } from "@rukki/core";

function interaction(name: string, options?: Array<{ name: string; value: unknown }>) {
  return {
    guild_id: "gA",
    member: { user: { id: "d1" } },
    data: { name: "rukki", options: [{ name, options: options ?? [] }] },
  };
}

describe("M7 — slash command handlers", () => {
  let stores: InMemoryStores;
  let events: DomainEventCollector;
  let handler: ReturnType<typeof createCommandHandlers>;

  beforeEach(async () => {
    stores = new InMemoryStores();
    events = new DomainEventCollector();
    const user = await stores.users.upsertByDiscordId({ discordUserId: "d1", email: null, displayName: "T" });
    await stores.guilds.upsert({ guildId: "gA", name: "G", icon: null });
    await stores.members.upsertRole({ guildId: "gA", user, role: "owner" });
    handler = createCommandHandlers({ stores, events, appBaseUrl: "https://app.test" });
  });

  it("/rukki set channel saves config; schedule is blocked until ad exists", async () => {
    await stores.configs.save({
      guildId: "gA",
      automationEnabled: false,
      partnershipChannelId: "chan_9",
      pingMode: "none",
      allowedPingRoleId: null,
      timezone: "Asia/Kolkata",
      quietHours: { startLocal: "23:00", endLocal: "07:00" },
      dataCollectionEnabled: false,
      excludedChannelIds: [],
      schemaVersion: 1,
      createdAt: "",
      updatedAt: "",
    });

    const blocked = await handler(
      interaction("schedule", [
        { name: "days", value: "Fri" },
        { name: "time", value: "19:00" },
        { name: "timezone", value: "Asia/Kolkata" },
      ]),
    );
    expect(blocked.data.content).toContain("⛔");
    expect(blocked.data.content).toContain("/rukki ad");

    await handler(interaction("ad", [{ name: "ad", value: "My Server\nFun!\ndiscord.gg/abc123" }]));
    const allowed = await handler(
      interaction("schedule", [
        { name: "days", value: "Fri,Sat" },
        { name: "time", value: "19:00" },
        { name: "timezone", value: "Asia/Kolkata" },
      ]),
    );
    expect(allowed.data.content).toContain("Schedule saved");
    expect(allowed.data.content).toContain("up to 5 partnerships/month");
    const config = await stores.configs.get("gA");
    expect(config?.pingMode).toBe("none");
  });
  it("accepts sloppy timezones like IST and rejects garbage", async () => {
    await handler(interaction("set", [{ name: "channel", value: "chan_7" }]));
    await handler(interaction("ad", [{ name: "ad", value: "My Server\nFun!\ndiscord.gg/abc123" }]));

    const ist = await handler(
      interaction("schedule", [
        { name: "days", value: "Fri" },
        { name: "time", value: "20:00" },
        { name: "timezone", value: "ist" },
      ]),
    );
    expect(ist.data.content).toContain("Schedule saved");
    expect(ist.data.content).toContain("(Asia/Kolkata)");

    const bad = await handler(
      interaction("schedule", [
        { name: "days", value: "Fri" },
        { name: "time", value: "20:00" },
        { name: "timezone", value: "+05:30" },
      ]),
    );
    expect(bad.data.content).toContain("Unknown timezone");
  });

  it("/rukki set channel persists the partnership channel", async () => {
    const res = await handler(interaction("set", [{ name: "channel", value: "chan_42" }]));
    expect(res.data.content).toContain("<#chan_42>");
    const config = await stores.configs.get("gA");
    expect(config?.partnershipChannelId).toBe("chan_42");
  });

  it("/rukki schedule without channel set is blocked with setup steps", async () => {
    const res = await handler(
      interaction("schedule", [
        { name: "days", value: "Mon" },
        { name: "time", value: "10:00" },
        { name: "timezone", value: "UTC" },
      ]),
    );
    expect(res.data.content).toContain("/rukki set channel");
    expect(res.data.content).toContain("/rukki ad");
  });

  it("/rukki ad: first paste saves v1; second paste without action errors and points to edit", async () => {
    const first = await handler(
      interaction("ad", [{ name: "ad", value: "My Server\nGreat community.\ndiscord.gg/abc123" }]),
    );
    expect(first.data.content).toContain("✅ Ad saved as version 1");

    const second = await handler(
      interaction("ad", [{ name: "ad", value: "Another Server\nDifferent.\ndiscord.gg/abc123" }]),
    );
    expect(second.data.content).toContain("already has an ad");
    expect(second.data.content).toContain("action:edit");

    const all = await stores.ads.listVersions("gA");
    expect(all).toHaveLength(1);
  });

  it("/rukki ad action:edit creates v2 while v1 stays frozen", async () => {
    await handler(interaction("ad", [{ name: "ad", value: "My Server\nGreat community.\ndiscord.gg/abc123" }]));
    const v1 = (await stores.ads.listVersions("gA"))[0]!;

    const edited = await handler(
      interaction("ad", [
        { name: "action", value: "edit" },
        { name: "ad", value: "My Server\nUpdated description.\ndiscord.gg/abc123" },
      ]),
    );
    expect(edited.data.content).toContain("version 2");

    const all = await stores.ads.listVersions("gA");
    expect(all).toHaveLength(2);
    expect(all[1]!.version).toBe(2);
    const rereadV1 = await stores.ads.getVersion(v1.adVersionId);
    expect(rereadV1?.description).toBe("Great community.");
  });

  it("/rukki ad action:edit without existing ad explains creation path", async () => {
    const res = await handler(
      interaction("ad", [
        { name: "action", value: "edit" },
        { name: "ad", value: "X\ndiscord.gg/abc123" },
      ]),
    );
    expect(res.data.content).toContain("don't have an ad yet");
  });

  it("/rukki ad action:preview with NO input shows the current saved ad", async () => {
    await handler(interaction("ad", [{ name: "ad", value: "My Server\nFun body.\ndiscord.gg/abc123" }]));
    const res = await handler(interaction("ad", [{ name: "action", value: "preview" }]));
    expect(res.data.content).toContain("CURRENT SAVED AD (v1)");
    expect(res.data.content).toContain("Fun body.");
    expect(res.data.content).toContain("discord.gg/abc123");
    expect((await stores.ads.listVersions("gA")).length).toBe(1);
  });

  it("/rukki ad action:preview with no input and no saved ad guides creation", async () => {
    const res = await handler(interaction("ad", [{ name: "action", value: "preview" }]));
    expect(res.data.content).toContain("Nothing to preview yet");
    expect(res.data.content).toContain("/rukki ad ad:");
  });

  it("bare /rukki ad acts as preview of current ad", async () => {
    const res = await handler(interaction("ad", []));
    expect(res.data.content).toContain("Nothing to preview yet");
  });

  it("/rukki ad action:save without paste asks for text", async () => {
    const res = await handler(interaction("ad", [{ name: "action", value: "save" }]));
    expect(res.data.content).toContain("Paste your ad text");
  });

  it("/rukki ad action:preview with new text previews without saving", async () => {
    const before = (await stores.ads.listVersions("gA")).length;
    const res = await handler(
      interaction("ad", [
        { name: "action", value: "preview" },
        { name: "ad", value: "Preview Only\nBody with @everyone.\ndiscord.gg/pv123" },
      ]),
    );
    expect(res.data.content).toContain("PREVIEW of your NEW text");
    expect((await stores.ads.listVersions("gA")).length).toBe(before);
  });

  it("every ad response carries the paste-in-popup textbox button", async () => {
    const saved = await handler(interaction("ad", [{ name: "ad", value: "My Server\nGreat community.\ndiscord.gg/abc123" }]));
    const preview = await handler(interaction("ad", [{ name: "action", value: "preview" }]));
    for (const res of [saved, preview]) {
      expect(JSON.stringify(res.data.components)).toContain("rukki_ad_modal");
      expect(JSON.stringify(res.data.components)).toContain("Paste ad");
    }
    const blockedSchedule = await handler(
      interaction("schedule", [{ name: "time", value: "19:00" }]),
    );
    expect(JSON.stringify(blockedSchedule.data.components)).toContain("rukki_ad_modal");
  });

  it("textbox popup submit (modal) saves the ad keeping line breaks", async () => {
    const res = await handler({
      type: 5,
      guild_id: "gA",
      member: { user: { id: "d1" } },
      data: {
        custom_id: "rukki_ad_text",
        components: [
          { components: [{ custom_id: "rukki_ad_text", value: "Popup Server\nFirst body line.\nSecond body line.\ndiscord.gg/modal1" }] },
        ],
      },
    });
    expect(res.data.content).toContain("✅ Ad saved as version 1");

    const all = await stores.ads.listVersions("gA");
    expect(all).toHaveLength(1);
    const saved = all[0]!;
    expect(saved.serverName).toBe("Popup Server");
    expect(saved.description).toBe("First body line.\nSecond body line.");

    const edited = await handler({
      type: 5,
      guild_id: "gA",
      member: { user: { id: "d1" } },
      data: {
        custom_id: "rukki_ad_text",
        components: [
          { components: [{ custom_id: "rukki_ad_text", value: "Popup Server\nEdited body.\ndiscord.gg/modal1" }] },
        ],
      },
    });
    expect(edited.data.content).toContain("version 2");
  });

  it("invisible unicode padding never lands in the stored server name or title detection", async () => {
    await handler(
      interaction("ad", [
        { name: "ad", value: "\u200E\u200FMy Server\u200E \u200B\nFun body.\ndiscord.gg/inv9" },
      ]),
    );
    const saved = (await stores.ads.listVersions("gA"))[0]!;
    expect(saved.serverName).toBe("My Server");
    expect(saved.description).toBe("Fun body.");
    expect(saved.serverName).not.toMatch(/[\u200B-\u200F\uFEFF]/);
  });

  it("single-line paste (slash option collapses newlines) extracts the name prefix and keeps the body", async () => {
    const blob =
      "ITSUKI CREW ---------------------- ⋆ Welcome to itsuki crew ⋆ Server info: active staff, events ⋆ What we provide: editing resources";
    await handler(
      interaction("ad", [{ name: "ad", value: `${blob}\ndiscord.gg/itsuki1` }]),
    );
    const saved = (await stores.ads.listVersions("gA"))[0]!;
    expect(saved.serverName).toBe("ITSUKI CREW");
    expect(saved.description).toContain("Welcome to itsuki crew");
    expect(saved.description).toContain("editing resources");
    expect(saved.description).not.toContain("ITSUKI CREW ---");
  });

  it("short single-line paste never ends up with an empty description", async () => {
    await handler(
      interaction("ad", [{ name: "ad", value: "Tiny Server\ndiscord.gg/tiny1" }]),
    );
    const saved = (await stores.ads.listVersions("gA"))[0]!;
    expect(saved.serverName).toBe("My Server");
    expect(saved.description).toContain("Tiny Server");
  });
});

describe("ad popup routing — bare /rukki ad opens the textbox", () => {
  const base = {
    type: 2,
    guild_id: "gA",
    member: { user: { id: "d1" } },
    data: { name: "rukki" },
  };

  it("bare /rukki ad opens the popup", () => {
    expect(shouldOpenAdPopup({ ...base, data: { name: "rukki", options: [{ name: "ad", options: [] }] } })).toBe(true);
  });

  it("does NOT open the popup when text or another command is given", () => {
    expect(shouldOpenAdPopup({
      ...base,
      data: { name: "rukki", options: [{ name: "ad", options: [{ name: "ad", value: "text here" }] }] },
    })).toBe(false);
    expect(shouldOpenAdPopup({
      ...base,
      data: { name: "rukki", options: [{ name: "ad", options: [{ name: "action", value: "preview" }] }] },
    })).toBe(false);
    expect(shouldOpenAdPopup({ ...base, data: { name: "rukki", options: [{ name: "usage", options: [] }] } })).toBe(false);
    expect(shouldOpenAdPopup({ ...base, type: 5, data: { custom_id: "x" } })).toBe(false);
  });

  it("opens the popup for action:edit and action:save with no text", () => {
    for (const action of ["edit", "save"]) {
      expect(shouldOpenAdPopup({
        ...base,
        data: { name: "rukki", options: [{ name: "ad", options: [{ name: "action", value: action }] }] },
      })).toBe(true);
    }
  });

  it("buildAdPopup prefills the textbox with the current saved ad", async () => {
    const stores2 = new InMemoryStores();
    const events2 = new DomainEventCollector();
    const user = await stores2.users.upsertByDiscordId({ discordUserId: "d1", email: null, displayName: "T" });
    await stores2.guilds.upsert({ guildId: "gA", name: "G", icon: null });
    await stores2.members.upsertRole({ guildId: "gA", user, role: "owner" });
    const h = createCommandHandlers({ stores: stores2, events: events2, appBaseUrl: "" });
    await h(interaction("ad", [{ name: "ad", value: "Prefill Crew\nBody keeps its line breaks.\ndiscord.gg/prefill" }]));

    const modal = await buildAdPopup(stores2, {
      type: 2,
      guild_id: "gA",
      data: { name: "rukki", options: [{ name: "ad", options: [] }] },
    });
    expect(modal).not.toBeNull();
    const serialized = JSON.stringify(modal);
    expect(serialized).toContain("Prefill Crew");
    expect(serialized).toContain("Body keeps its line breaks.");
    expect(serialized).toContain("discord.gg/prefill");

    const empty = await buildAdPopup(stores2, {
      type: 2,
      guild_id: "gB",
      data: { name: "rukki", options: [{ name: "ad", options: [] }] },
    });
    expect(empty).not.toBeNull();
    expect(JSON.stringify(empty)).not.toContain("Prefill Crew");

    const notAd = await buildAdPopup(stores2, {
      type: 2,
      guild_id: "gA",
      data: { name: "rukki", options: [{ name: "usage", options: [] }] },
    });
    expect(notAd).toBeNull();
  });
});

describe("M7 — misc commands", () => {
  let stores: InMemoryStores;
  let events: DomainEventCollector;
  let handler: ReturnType<typeof createCommandHandlers>;

  beforeEach(async () => {
    stores = new InMemoryStores();
    events = new DomainEventCollector();
    const user = await stores.users.upsertByDiscordId({ discordUserId: "d1", email: null, displayName: "T" });
    await stores.guilds.upsert({ guildId: "gA", name: "G", icon: null });
    await stores.members.upsertRole({ guildId: "gA", user, role: "owner" });
    handler = createCommandHandlers({ stores, events, appBaseUrl: "https://app.test" });
  });

  it("/rukki usage shows used/allowance and is always ephemeral", async () => {
    const res = await handler(interaction("usage"));
    expect(res.data.flags).toBe(64);
    expect(res.data.content).toMatch(/Usage: 0 \/ 5/);
    expect(res.data.content).not.toMatch(/Dashboard/);
  });

  it("/rukki upgrade lists paid plans with Razorpay note", async () => {
    const res = await handler(interaction("upgrade"));
    expect(res.data.content).toContain("Pro: $5/mo - 30 partnerships + AI Analyzer");
    expect(res.data.content).toContain("Razorpay");
  });

  it("unauthorized Discord user is rejected on every mutating command", async () => {
    const stranger = interaction("schedule", [{ name: "channel", value: "c" }]);
    stranger.member!.user!.id = "d-stranger";
    const res = await handler(stranger);
    expect(res.data.content).toMatch(/owner or have Manage Server/i);
  });

  it("audit events are emitted for set/schedule/ad mutations", async () => {
    await handler(interaction("set", [{ name: "channel", value: "chan_1" }]));
    await handler(interaction("ad", [
      { name: "ad", value: "New Server\nCool description here.\ndiscord.gg/z" },
    ]));
    await handler(interaction("schedule", [
      { name: "days", value: "Fri" },
      { name: "time", value: "19:00" },
      { name: "timezone", value: "Asia/Kolkata" },
    ]));
    const types = events.drain().map((e) => e.eventType);
    expect(types).toContain("GUILD_CONFIG_UPDATED");
    expect(types).toContain("SCHEDULE_UPDATED");
    expect(types).toContain("AD_VERSION_CREATED");
  });
});
