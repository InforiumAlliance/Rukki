import { loadDotEnv } from "./env.js";
loadDotEnv();

process.on("unhandledRejection", (reason) => {
  console.error(`[bot] unhandled rejection (kept alive): ${reason instanceof Error ? reason.message : String(reason)}`);
});

async function bootstrap(): Promise<void> {
  const { startBot, loadBotConfig } = await import("./runtime.js");
  const { worker, gateway } = await startBot(loadBotConfig());

  process.on("SIGINT", () => {
    void worker?.stop();
    gateway?.close();
    process.exit(0);
  });
}

void bootstrap();
