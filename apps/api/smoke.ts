import { buildApp } from "./src/server.ts";
import type { SessionManager } from "./src/session.ts";

const SECRET = "s".repeat(48);
const app = await buildApp({ logger: false, sessionSecret: SECRET });
await app.listen({ port: 8091 });

import { buildApp } from "./src/server.ts";
import type { SessionManager } from "./src/session.ts";
import type { InMemoryStores } from "@rukki/core";

const handle = (app as unknown as {
  rukki: { stores: InMemoryStores; sessions: SessionManager | null };
}).rukki;

await handle.stores.guilds.upsert({ guildId: "g1", name: "Test Guild", icon: null });
await handle.stores.members.upsertRole({
  guildId: "g1",
  user: { userId: "usr_1", discordUserId: "d1", email: null, displayName: "Tester", status: "active", schemaVersion: 1, createdAt: "", updatedAt: "" },
  role: "owner",
});

const sm = handle.sessions!;
const sess = sm.create({ userId: "usr_1", discordUserId: "d1", accessToken: "a", refreshToken: "r" });
const cookie = sm.serializeCookie(sess.sessionId);
const H = { cookie, "content-type": "application/json" };

const put = async (url: string, body: unknown) => {
  const res = await fetch(`http://127.0.0.1:8091${url}`, { method: "PUT", headers: H, body: JSON.stringify(body) });
  return res;
};
const post = async (url: string, body: unknown) => {
  const res = await fetch(`http://127.0.0.1:8091${url}`, { method: "POST", headers: H, body: JSON.stringify(body) });
  return res;
};

const cfg = await put("/api/guilds/g1/config", {
  partnershipChannelId: "chan_1",
  pingMode: "everyone",
  timezone: "Asia/Kolkata",
});
console.log("config(free→ping downgrade):", cfg.status, (await cfg.json()).config?.pingMode);

const ad = await post("/api/guilds/g1/ads", {
  ad: {
    serverName: "My Server",
    description: "Line one.\nLine two with @everyone inside.\nLine three.",
    category: "gaming",
    inviteUrl: "https://discord.gg/abc",
    cta: "Join now",
  },
});
const adJson = await ad.json();
console.log("ad create:", ad.status, "v" + adJson.adVersion?.version, "| warnings:", JSON.stringify(adJson.warnings));

const preview = await post("/api/guilds/g1/ads/preview", {
  ad: { serverName: "X", description: "hi @here", category: "g", inviteUrl: "https://discord.gg/x" },
});
console.log("preview:", preview.status, (await preview.json()).preview?.warnings?.length, "warnings");

const sched = await put("/api/guilds/g1/schedule", {
  days: [5],
  localTime: "19:00",
  timezone: "Asia/Kolkata",
  quietHours: { startLocal: "23:00", endLocal: "07:00" },
});
const schedJson = await sched.json();
console.log("schedule:", sched.status, "nextRun:", schedJson.schedule?.nextRunAt);

const badSched = await put("/api/guilds/g1/schedule", {
  days: [5],
  localTime: "03:00",
  timezone: "Asia/Kolkata",
  quietHours: { startLocal: "23:00", endLocal: "07:00" },
});
console.log("quiet-hours rejection:", badSched.status);

const noAuth = await fetch("http://127.0.0.1:8091/api/guilds/g1/config");
console.log("unauthenticated access:", noAuth.status);

await app.close();
process.exit(0);
