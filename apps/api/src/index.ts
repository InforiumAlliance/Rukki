import { loadDotEnv } from "./env.js";
loadDotEnv();

process.on("unhandledRejection", (reason) => {
  console.error(`[api] unhandled rejection (kept alive): ${reason instanceof Error ? reason.message : String(reason)}`);
});

async function bootstrap(): Promise<void> {
  const { resolveStores } = await import("./storeFactory.js");
  const stores = await resolveStores("api");

  const { buildApp, loadApiEnv } = await import("./server.js");
  const cfg = loadApiEnv();
  const app = await buildApp({
    oauth: cfg.oauth,
    botToken: cfg.botToken,
    sessionSecret: cfg.sessionSecret,
    stores,
  });
  await app.listen({ port: cfg.port, host: "0.0.0.0" });
}

void bootstrap();
