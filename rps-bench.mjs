const URLS = {
  health: "http://localhost:8080/health",
  metrics: "http://localhost:8080/api/admin/metrics",
  metricsProxy: "http://localhost:3100/api/admin/metrics",
};
const TOKEN = process.env.ADMIN_API_TOKEN ?? "dd";
const CONCURRENCY = 50;

async function bench(name, url, opts, total) {
  const headers = opts?.headers ?? {};
  let ok = 0, fail = 0, err500 = 0;
  const lat = [];
  const start = performance.now();
  // chunk by concurrency to simulate RPS per second
  for (let i = 0; i < total; i += CONCURRENCY) {
    const batch = Math.min(CONCURRENCY, total - i);
    const t0 = performance.now();
    const res = await Promise.all(
      Array.from({ length: batch }, async () => {
        const s = performance.now();
        try {
          const r = await fetch(url, { headers });
          const e = performance.now() - s;
          lat.push(e);
          if (r.status === 200) ok++; else if (r.status >= 500) err500++;
          else fail++;
          await r.text().catch(()=>{});
          return r.status;
        } catch (e) {
          lat.push(performance.now() - s);
          fail++;
          return 0;
        }
      })
    );
  }
  const dt = (performance.now() - start) / 1000;
  lat.sort((a,b)=>a-b);
  const p50 = lat[Math.floor(lat.length*0.5)]?.toFixed(1) ?? 0;
  const p95 = lat[Math.floor(lat.length*0.95)]?.toFixed(1) ?? 0;
  const rps = (total / dt).toFixed(1);
  console.log(`${name.padEnd(18)} total=${total} conc=${CONCURRENCY} ok=${ok} fail=${fail} 500=${err500} time=${dt.toFixed(2)}s  RPS=${rps}  p50=${p50}ms p95=${p95}ms`);
  return { rps: Number(rps), ok, fail, err500, p95: Number(p95) };
}

console.log(`ADMIN_API_TOKEN=${TOKEN.slice(0,2)}**  concurrency=${CONCURRENCY}`);
await bench("health", URLS.health, {}, 500);
await bench("metrics direct", URLS.metrics, { headers: { "x-admin-token": TOKEN } }, 500);
await bench("metrics proxy", URLS.metricsProxy, { headers: { "x-admin-token": TOKEN } }, 500);

// burst 1000 in ~2 waves = ~500 RPS simulation
await bench("health 1K", URLS.health, {}, 1000);
await bench("metrics 1K", URLS.metrics, { headers: { "x-admin-token": TOKEN } }, 1000);
