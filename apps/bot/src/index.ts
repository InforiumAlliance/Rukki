import { loadDotEnv } from "./env.js";
loadDotEnv();

process.on("unhandledRejection", (reason) => {
  console.error(`[bot] unhandled rejection (kept alive): ${reason instanceof Error ? reason.message : String(reason)}`);
});

async function bootstrap(): Promise<void> {
  const { startBot, loadBotConfig } = await import("./runtime.js");
  const config = loadBotConfig();
  const { worker, gateway } = await startBot(config);

  // If gateway was requested but didn't connect, keep process alive so
  // gateway retry logic (gateway.ts) can recover. Worker timer + scanner are
  // unref'd, so without this the process would exit 0 silently and `concurrently`
  // would think bot succeeded while it's dead.
  if (config.gatewayEnabled && config.botToken && !gateway) {
    console.warn("[bot] gateway not connected on startup — will retry in background. Keeping process alive.");
    const keepAlive = setInterval(() => {
      console.warn("[bot] still waiting for gateway...");
    }, 30_000);
    void keepAlive; // ref'd — prevents silent exit 0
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
