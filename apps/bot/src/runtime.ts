import { existsSync } from "node:fs";
import { join } from "node:path";
import { InMemoryJobStore } from "@rukki/jobs";
import {
  connectGateway,
  INTENTS,
  registerSlashCommands,
} from "@rukki/discord-adapter";
import type { GatewayHandle } from "@rukki/discord-adapter";
import type { WorkerHandle } from "./worker.js";

export interface BotRuntimeConfig {
  botToken: string | null;
  applicationId: string | null;
  nodeId: string;
  role: "api" | "worker" | "all";
  gatewayEnabled: boolean;
  workersEnabled: boolean;
}

export function loadBotConfig(env: NodeJS.ProcessEnv = process.env): BotRuntimeConfig {
  const role = (env.NODE_ROLE as BotRuntimeConfig["role"] | undefined) ?? "all";
  return {
    botToken: env.DISCORD_BOT_TOKEN || null,
    applicationId: env.DISCORD_APPLICATION_ID || null,
    nodeId: env.NODE_ID ?? `node-${process.pid}`,
    role,
    gatewayEnabled: role === "api" || role === "all",
    workersEnabled: role === "worker" || role === "all",
  };
}

function hasGoogleCredentials(): boolean {
  const explicit = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (explicit && existsSync(explicit)) return true;
  const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
  if (!home) return false;
  const gcloudAdc =
    process.platform === "win32"
      ? join(home, "AppData", "Roaming", "gcloud", "application_default_credentials.json")
      : join(home, ".config", "gcloud", "application_default_credentials.json");
  return existsSync(gcloudAdc);
}

async function buildJobStore(nodeId: string): Promise<InMemoryJobStore | object> {
  const { resolveStoreDriver } = await import("./storeFactory.js");
  const driver = resolveStoreDriver();

  if (driver === "memory") {
    console.info(`[bot] node=${nodeId} job store: in-memory (STORE_DRIVER=memory).`);
    return new InMemoryJobStore();
  }

  if (driver === "supabase") {
    try {
      const { createSupabaseClient, probeSupabase, SupabaseJobStore } = await import("@rukki/supabase");
      const client = createSupabaseClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!);
      await probeSupabase(client);
      console.info(`[bot] node=${nodeId} job store: Supabase.`);
      return new SupabaseJobStore(client);
    } catch (err) {
      console.warn(
        `[bot] node=${nodeId} Supabase unreachable (${
          err instanceof Error ? err.message.split("\n")[0] : "error"
        }) — falling back to in-memory job store.`,
      );
      return new InMemoryJobStore();
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) {
    console.info(`[bot] node=${nodeId} job store: in-memory (FIREBASE_PROJECT_ID not set).`);
    return new InMemoryJobStore();
  }
  if (!hasGoogleCredentials()) {
    console.warn(
      `[bot] node=${nodeId} job store: in-memory — Firebase credentials missing. ` +
        `Set GOOGLE_APPLICATION_CREDENTIALS to a service-account JSON to enable Firestore.`,
    );
    return new InMemoryJobStore();
  }
  try {
    const { initializeApp, getApps } = await import("firebase-admin/app");
    const { getFirestore } = await import("firebase-admin/firestore");
    const { FirestoreJobStore } = await import("@rukki/firestore");
    const name = `rukki-${nodeId}`;
    const app = getApps().find((a) => a.name === name) ?? initializeApp({ projectId }, name);
    const db = getFirestore(app);
    await db.collection("jobQueue").limit(1).get();
    console.info(`[bot] node=${nodeId} job store: Firestore (${projectId}).`);
    return new FirestoreJobStore(db);
  } catch (err) {
    console.warn(
      `[bot] node=${nodeId} Firestore unreachable (${
        err instanceof Error ? err.message.split("\n")[0] : "error"
      }) — falling back to in-memory store.`,
    );
    return new InMemoryJobStore();
  }
}

export async function startBot(config: BotRuntimeConfig): Promise<{ worker: WorkerHandle | null; gateway: GatewayHandle | null }> {
  let worker: WorkerHandle | null = null;
  let gateway: GatewayHandle | null = null;

  if (!config.botToken) {
    console.warn("[bot] DISCORD_BOT_TOKEN not set - add it to .env to bring the bot online.");
  }

  const jobStore = await buildJobStore(config.nodeId);

  if (config.workersEnabled) {
    const { startWorkerLoop } = await import("./worker.js");
    worker = startWorkerLoop({ store: jobStore as InMemoryJobStore, nodeId: config.nodeId, botToken: config.botToken });
    console.info(`[bot] node=${config.nodeId} role=${config.role} job workers running.`);
  }

  if (config.botToken && config.gatewayEnabled) {
    // Registration and gateway are decoupled — a 429 on registration must NOT kill the gateway.
    // Cloudflare 1015 on Render shared egress IPs is common; we log and continue.
    const skipRegister = process.env.SKIP_COMMAND_REGISTER === "1" || process.env.SKIP_COMMAND_REGISTER === "true";
    if (config.applicationId && !skipRegister) {
      try {
        const status = await registerSlashCommands({
          applicationId: config.applicationId,
          botToken: config.botToken!,
          guildId: process.env.DISCORD_GUILD_ID || null,
        });
        console.info(
          `[bot] /rukki commands registered (${status})${process.env.DISCORD_GUILD_ID ? " to guild — updates are INSTANT." : " globally (may take up to an hour to appear)."}`,
        );
      } catch (err) {
        const isRateLimited = err instanceof Error && /failed \(429\)/.test(err.message);
        const retryHint =
          err instanceof Error && "retryAfterMs" in err && (err as { retryAfterMs: number | null }).retryAfterMs
            ? ` — retry after ${Math.ceil(((err as { retryAfterMs: number }).retryAfterMs) / 1000)}s`
            : "";
        if (isRateLimited) {
          console.warn(
            `[bot] command registration rate-limited (429/1015)${retryHint} — skipping this startup, gateway will still connect. ` +
              `Shared Render IPs get Cloudflare-banned easily. Set SKIP_COMMAND_REGISTER=1 and register via one-off deploy, ` +
              `or set DISCORD_GUILD_ID for guild-scoped instant updates. Err: ${err instanceof Error ? err.message.slice(0, 400) : String(err)}`,
          );
        } else {
          console.warn(
            `[bot] command registration failed (non-fatal, gateway will still connect): ${err instanceof Error ? err.message.slice(0, 600) : String(err)}`,
          );
        }
      }
    } else if (skipRegister) {
      console.info("[bot] SKIP_COMMAND_REGISTER set — skipping command registration, connecting gateway only.");
    }
    try {

      const { createCommandHandlers } = await import("./commandHandlers.js");
      const { resolveStores } = await import("./storeFactory.js");
      const stores = await resolveStores("bot");
      const handler = createCommandHandlers({
        stores: stores as never,
        events: new (await import("@rukki/core")).DomainEventCollector(),
        appBaseUrl: process.env.APP_BASE_URL ?? "",
        botToken: config.botToken,
      });

      const conn = connectGateway({
        token: config.botToken,
        intents: INTENTS.GUILDS,
        onReady: () => console.info("[bot] ✅ gateway connected — bot is ONLINE."),
        onError: (err) =>
          console.error(`[bot] gateway: ${err instanceof Error ? err.message : String(err)}`),
        onDispatch: async (type, data) => {
          if (type !== "INTERACTION_CREATE") return;
          const interaction = data as unknown as {
            id: string;
            token: string;
            type?: number;
            guild_id?: string;
            member?: { user?: { id: string; username?: string; global_name?: string }; permissions?: string };
            user?: { id: string; username?: string; global_name?: string };
            data?: { custom_id?: string; name?: string; options?: Array<{ name: string; value?: unknown; options?: Array<{ name: string; value: unknown }> }> };
          };

          const { deferInteractionEphemeral, editInteractionOriginal } = await import(
            "@rukki/discord-adapter"
          );

          if (interaction.type === 3 && interaction.data?.custom_id === "rukki_ad_modal") {
            const { respondWithModal, adPasteModal } = await import("@rukki/discord-adapter");
            try {
              await respondWithModal(interaction.id, interaction.token, adPasteModal());
            } catch (err) {
              console.error(`[bot] open ad popup failed: ${err instanceof Error ? err.message : String(err)}`);
            }
            return;
          }

          const { buildAdPopup } = await import("./commandHandlers.js");
          if (interaction.type === 2) {
            const modal = await buildAdPopup(
              stores as Parameters<typeof buildAdPopup>[0],
              interaction as Parameters<typeof buildAdPopup>[1],
            ).catch(() => null);
            if (modal) {
              const { respondWithModal } = await import("@rukki/discord-adapter");
              try {
                await respondWithModal(interaction.id, interaction.token, modal);
                return;
              } catch (err) {
                console.error(`[bot] open ad popup failed: ${err instanceof Error ? err.message : String(err)}`);
              }
            }
          }

          try {
            await deferInteractionEphemeral(interaction.id, interaction.token);
          } catch (err) {
            console.error(`[bot] defer failed: ${err instanceof Error ? err.message : String(err)}`);
            return;
          }

          try {
            const response = await handler(interaction as Parameters<typeof handler>[0]);
            await editInteractionOriginal(config.applicationId ?? "", interaction.token, response.data.content);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            console.error(`[bot] handler error: ${message}`);
            await editInteractionOriginal(
              config.applicationId ?? "",
              interaction.token,
              `⚠️ Something went wrong: ${message.slice(0, 300)}`,
            ).catch(() => undefined);
          }
        },
      });
      gateway = await conn.handle;

      const { scanDueSchedules } = await import("@rukki/core");
      const scanner = setInterval(() => {
        void scanDueSchedules({
          schedules: stores.schedules,
          jobs: jobStore as never,
          isGloballyPaused: () => false,
          canGuildRun: async (guildId) => {
            try {
              const cfg = await stores.configs.get(guildId);
              if (!cfg?.partnershipChannelId) return false;
              const ads = await stores.ads.listVersions(guildId);
              if (ads.length === 0) return false;
              const { computeBotChannelPermissions } = await import(
                "@rukki/discord-adapter"
              );
              const check = await computeBotChannelPermissions({
                botToken: config.botToken!,
                guildId,
                channelId: cfg.partnershipChannelId,
              });
              return check.channelStatus !== "blocked";
            } catch {
              return false;
            }
          },
        }).catch(() => undefined);
      }, 60_000);
      scanner.unref?.();
    } catch (err) {
      console.error(
        `[bot] failed to start gateway: ${err instanceof Error ? err.message : String(err)} — check DISCORD_BOT_TOKEN.`,
      );
    }
  }

  return { worker, gateway };
}
