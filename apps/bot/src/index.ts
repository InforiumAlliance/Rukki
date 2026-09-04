import { loadDotEnv } from "./env.js";
loadDotEnv();

process.on("unhandledRejection", (reason) => {
  console.error(`[bot] unhandled rejection (kept alive): ${reason instanceof Error ? reason.message : String(reason)}`);
});

async function bootstrap(): Promise<void> {
  const { startBot, loadBotConfig } = await import("./runtime.js");
  const config = loadBotConfig();
  const { worker, gateway } = await startBot(config);

  // Worker timer + scanner are unref'd and gateway retry uses setTimeout,
  // so without a ref'd handle the process would exit 0 silently and
  // `concurrently` would think bot succeeded while it's dead.
  // Keep a ref'd heartbeat whenever gateway is expected — gateway.ts will
  // retry fetchGatewayUrl (1015) with backoff until Cloudflare ban lifts.
  if (config.gatewayEnabled && config.botToken) {
    if (!gateway) console.warn("[bot] gateway not connected on startup — will retry in background. Keeping process alive.");
    const keepAlive = setInterval(() => {
      // No-op heartbeat to keep event loop ref'd; gateway.ts logs its own retries
    }, 60_000);
    void keepAlive;
  }

  process.on("SIGINT", () => {
    void worker?.stop();
    gateway?.close();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    void worker?.stop();
    gateway?.close();
    process.exit(0);
  });
}

void bootstrap();
